mod mcp_proxy;
mod service;

use clap::{Parser, Subcommand};
use reqwest::Client;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::process::{Command, ExitCode};
use tracing_subscriber::EnvFilter;
use tuhdoo_core::{DATA_REF, Priority, SCHEMA_VERSION, TaskStatus};
use tuhdoo_store::{CreateTaskInput, Store, StorePaths};

#[derive(Parser)]
#[command(
    name = "tuhdoo",
    version,
    about = "Local-first task tracker and MCP daemon backed by a hidden Git ref"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Run the single user-level tuhdoo daemon (Web UI + REST/SSE + Streamable HTTP MCP)
    Serve {
        /// Bind address (overrides config.toml bind)
        #[arg(long)]
        bind: Option<String>,
    },

    /// Manage the OS background service (launchd on macOS, systemd --user on Linux)
    Service {
        #[command(subcommand)]
        action: ServiceAction,
    },

    /// Open the embedded Web App in your browser (auto-attaching the current repo)
    Open {
        /// Daemon base URL (defaults to http://<config.bind>)
        #[arg(long)]
        url: Option<String>,
    },

    /// Quickly capture a task from the terminal
    Add {
        /// Task title
        title: String,
        /// Start in `ready` status instead of `inbox`
        #[arg(long)]
        ready: bool,
        /// Optional description
        #[arg(long, short = 'd', default_value = "")]
        desc: String,
        /// Priority 0 (Urgent) through 3 (Low)
        #[arg(long, short = 'p')]
        priority: Option<u8>,
        /// Epic ULID or title
        #[arg(long, short = 'e')]
        epic: Option<String>,
        /// Repository path or slug (defaults to current working directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon URL (falls back to direct local write if daemon is not running)
        #[arg(long)]
        url: Option<String>,
    },

    /// Manage registered repositories and private-ledger redirects
    Repo {
        #[command(subcommand)]
        action: RepoAction,
    },

    /// Stdio-to-HTTP MCP proxy for harnesses that do not yet support Streamable HTTP
    Mcp {
        /// MCP endpoint URL (defaults to http://<config.bind>/mcp)
        #[arg(long)]
        url: Option<String>,
        /// Default repository path or slug (defaults to current working directory)
        #[arg(long)]
        repo: Option<String>,
    },

    /// Print version, config paths, and storage ref info
    Info,
}

#[derive(Subcommand)]
enum ServiceAction {
    /// Install and start the user-level background daemon
    Install {
        #[arg(long, default_value = tuhdoo_server::DEFAULT_BIND)]
        bind: String,
    },
    /// Stop and remove the user-level background daemon
    Uninstall,
    /// Show background service status
    Status,
}

#[derive(Subcommand)]
enum RepoAction {
    /// List all registered repositories
    List,
    /// Map a repository to a separate private ledger remote (zero committed repo files)
    Map {
        /// Private Git remote URL (e.g. https://github.com/you/private-ledger.git)
        ledger_remote: String,
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
    },
    /// Remove a repository's private ledger redirect (revert to its own refs/tuhdoo/data)
    Unmap {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
    },
    /// Force an immediate sync of refs/tuhdoo/data with remote
    Sync {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::FAILURE
        }
    }
}

async fn run(cli: Cli) -> Result<(), String> {
    let paths = StorePaths::default_system();

    match cli.command {
        Commands::Serve { bind } => {
            tracing_subscriber::fmt()
                .with_env_filter(
                    EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
                )
                .init();

            let store = Store::open_with_syncer(paths).map_err(|e| e.to_string())?;
            if let Ok(cwd) = std::env::current_dir() {
                let _ = store.ensure_repo_by_path(&cwd);
            }
            let bind_addr = bind.unwrap_or_else(|| store.config_snapshot().bind);
            println!("tuhdoo daemon running:");
            println!("  Web UI:  http://{bind_addr}");
            println!("  MCP URL: http://{bind_addr}/mcp");
            tuhdoo_server::serve(store, &bind_addr)
                .await
                .map_err(|e| e.to_string())
        }

        Commands::Service { action } => match action {
            ServiceAction::Install { bind } => service::install(&bind),
            ServiceAction::Uninstall => service::uninstall(),
            ServiceAction::Status => service::status(),
        },

        Commands::Open { url } => {
            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let base_url =
                url.unwrap_or_else(|| format!("http://{}", store.config_snapshot().bind));
            let token = store.config_snapshot().auth_token;

            if let Ok(cwd) = std::env::current_dir() {
                let client = Client::new();
                let mut req = client
                    .post(format!("{base_url}/api/v1/repos"))
                    .json(&json!({ "path": cwd }));
                if let Some(ref tok) = token {
                    req = req.bearer_auth(tok);
                }
                if req.send().await.is_err() {
                    let _ = store.ensure_repo_by_path(&cwd);
                    eprintln!(
                        "note: daemon does not appear to be listening at {base_url} (start with `tuhdoo serve` or `tuhdoo service install`)"
                    );
                }
            }
            open_browser(&base_url)?;
            println!("Opened {base_url}");
            Ok(())
        }

        Commands::Add {
            title,
            ready,
            desc,
            priority,
            epic,
            repo,
            url,
        } => {
            let prio = match priority {
                Some(p) => Some(
                    Priority::from_u8(p)
                        .ok_or_else(|| format!("invalid priority {p}; expected 0..=3"))?,
                ),
                None => None,
            };
            let status = if ready {
                TaskStatus::Ready
            } else {
                TaskStatus::Inbox
            };
            let repo_arg = resolve_repo_arg(repo)?;
            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let cfg = store.config_snapshot();
            let base_url = url.unwrap_or_else(|| format!("http://{}", cfg.bind));

            // Try talking to the running daemon first so open browser tabs update live via SSE.
            let client = Client::new();
            let resolved_epic = resolve_epic_via_http(
                &client,
                &base_url,
                cfg.auth_token.as_deref(),
                &repo_arg,
                epic.as_deref(),
            )
            .await;

            let mut req = client
                .post(format!("{base_url}/api/v1/tasks"))
                .json(&json!({
                    "repo": repo_arg,
                    "title": title,
                    "description": desc,
                    "status": status,
                    "priority": prio,
                    "epic_id": resolved_epic,
                }));
            if let Some(ref tok) = cfg.auth_token {
                req = req.bearer_auth(tok);
            }

            if let Ok(resp) = req.send().await {
                if resp.status().is_success() {
                    let created: Value = resp.json().await.map_err(|e| e.to_string())?;
                    println!(
                        "Created {} ({}) — {}",
                        created["display_id"].as_str().unwrap_or("?"),
                        created["status"].as_str().unwrap_or("?"),
                        created["title"].as_str().unwrap_or("")
                    );
                    return Ok(());
                } else {
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("daemon returned error: {body}"));
                }
            }

            // Fallback: write directly to local refs/tuhdoo/data if daemon is stopped.
            let repo_id = store
                .resolve_repo_id(&repo_arg)
                .map_err(|e| e.to_string())?;
            let epic_id = resolve_epic_offline(&store, &repo_id, epic.as_deref())?;
            let created = store
                .create_task(
                    &repo_id,
                    CreateTaskInput {
                        title,
                        description: desc,
                        status: Some(status),
                        priority: prio,
                        epic_id,
                        blocked_reason: None,
                        blocked_by: Vec::new(),
                    },
                )
                .map_err(|e| e.to_string())?;
            println!(
                "Created {} ({:?}) — {} (local; daemon not running)",
                created.task.display_id, created.task.status, created.task.title
            );
            Ok(())
        }

        Commands::Repo { action } => {
            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            match action {
                RepoAction::List => {
                    let repos = store.list_repos().map_err(|e| e.to_string())?;
                    if repos.is_empty() {
                        println!("No repositories registered yet.");
                        return Ok(());
                    }
                    for r in repos {
                        let ledger = r
                            .ledger_remote
                            .as_deref()
                            .map(|u| format!(" -> ledger: {u}"))
                            .unwrap_or_default();
                        println!("{} [{}] ({}){}", r.id, r.prefix, r.local_path, ledger);
                    }
                    Ok(())
                }
                RepoAction::Map {
                    ledger_remote,
                    repo,
                } => {
                    let repo_arg = resolve_repo_arg(repo)?;
                    let view = store
                        .set_ledger_mapping(&repo_arg, Some(ledger_remote))
                        .map_err(|e| e.to_string())?;
                    println!(
                        "Mapped {} -> {}",
                        view.id,
                        view.ledger_remote.as_deref().unwrap_or("")
                    );
                    Ok(())
                }
                RepoAction::Unmap { repo } => {
                    let repo_arg = resolve_repo_arg(repo)?;
                    let view = store
                        .set_ledger_mapping(&repo_arg, None)
                        .map_err(|e| e.to_string())?;
                    println!("Unmapped private ledger for {}", view.id);
                    Ok(())
                }
                RepoAction::Sync { repo } => {
                    let repo_arg = resolve_repo_arg(repo)?;
                    let outcome = store
                        .sync_repo(&repo_arg)
                        .await
                        .map_err(|e| e.to_string())?;
                    println!("Sync {repo_arg}: {:?}", outcome);
                    Ok(())
                }
            }
        }

        Commands::Mcp { url, repo } => {
            let cfg = tuhdoo_store::DaemonConfig::load_or_create(&paths.config_path)
                .map_err(|e| e.to_string())?;
            let endpoint = url.unwrap_or_else(|| format!("http://{}/mcp", cfg.bind));
            let default_repo = repo.or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|p| p.display().to_string())
            });
            mcp_proxy::run_stdio_proxy(&endpoint, default_repo, cfg.auth_token).await
        }

        Commands::Info => {
            println!(
                "tuhdoo {} (schema v{}, ref {})",
                env!("CARGO_PKG_VERSION"),
                SCHEMA_VERSION,
                DATA_REF
            );
            println!("config:  {}", paths.config_path.display());
            println!("cache:   {}", paths.cache_db_path.display());
            println!("mirrors: {}", paths.mirrors_dir.display());
            Ok(())
        }
    }
}

fn resolve_repo_arg(explicit: Option<String>) -> Result<String, String> {
    if let Some(r) = explicit {
        return Ok(r);
    }
    let cwd: PathBuf = std::env::current_dir().map_err(|e| e.to_string())?;
    Ok(cwd.display().to_string())
}

async fn resolve_epic_via_http(
    client: &Client,
    base_url: &str,
    token: Option<&str>,
    repo_arg: &str,
    epic_arg: Option<&str>,
) -> Option<String> {
    let needle = epic_arg?.trim();
    if needle.is_empty() {
        return None;
    }
    let mut req = client
        .get(format!("{base_url}/api/v1/epics"))
        .query(&[("repo", repo_arg)]);
    if let Some(tok) = token {
        req = req.bearer_auth(tok);
    }
    let Ok(resp) = req.send().await else {
        return Some(needle.to_string());
    };
    let Ok(epics) = resp.json::<Vec<Value>>().await else {
        return Some(needle.to_string());
    };
    epics
        .iter()
        .find(|e| {
            e["id"].as_str() == Some(needle)
                || e["title"]
                    .as_str()
                    .map(|t| t.eq_ignore_ascii_case(needle))
                    .unwrap_or(false)
        })
        .and_then(|e| e["id"].as_str())
        .map(ToOwned::to_owned)
        .or_else(|| Some(needle.to_string()))
}

fn resolve_epic_offline(
    store: &Store,
    repo_id: &str,
    epic_arg: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(needle) = epic_arg.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let epics = store.list_epics(Some(repo_id)).map_err(|e| e.to_string())?;
    if let Some(found) = epics
        .into_iter()
        .find(|e| e.id == needle || e.title.eq_ignore_ascii_case(needle))
    {
        return Ok(Some(found.id));
    }
    Err(format!("epic not found: {needle}"))
}

fn open_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(url).status();
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(url).status();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let status: Result<std::process::ExitStatus, std::io::Error> = Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "unsupported platform",
    ));

    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("browser launcher exited with {s}")),
        Err(e) => Err(format!("could not open browser for {url}: {e}")),
    }
}
