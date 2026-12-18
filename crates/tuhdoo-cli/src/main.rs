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
        /// Bind address (defaults to config.toml bind, or 0.0.0.0:$PORT in --hosted mode)
        #[arg(long)]
        bind: Option<String>,
        /// Hosted server mode: binds 0.0.0.0, requires bearer auth, skips local CWD auto-attach
        #[arg(long)]
        hosted: bool,
        /// Bearer auth token (or set TUHDOO_AUTH_TOKEN env var / config.toml auth_token)
        #[arg(long, env = "TUHDOO_AUTH_TOKEN")]
        token: Option<String>,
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
        /// Label(s) to tag the task with (repeatable or comma-separated, e.g. -l human,ops)
        #[arg(long = "label", short = 'l', value_delimiter = ',')]
        labels: Vec<String>,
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

    /// Import tasks and notes from a legacy tuhdoo v0 branch (`refs/heads/tuhdoo`)
    ImportV0 {
        /// Source Git ref carrying v0 events (e.g. refs/heads/tuhdoo or origin/tuhdoo)
        #[arg(long = "ref", default_value = "refs/heads/tuhdoo")]
        source_ref: String,
        /// Optional separate Git repo path to read the v0 branch from (e.g. internal-docs)
        #[arg(long)]
        source: Option<PathBuf>,
        /// Target repository path or slug (defaults to current working directory)
        #[arg(long)]
        repo: Option<String>,
        /// Preview import counts without writing to refs/tuhdoo/data
        #[arg(long)]
        dry_run: bool,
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
    List {
        /// Daemon base URL (falls back to local config if daemon is stopped)
        #[arg(long)]
        url: Option<String>,
    },
    /// Map a repository to a separate private ledger remote (zero committed repo files)
    Map {
        /// Private Git remote URL (e.g. https://github.com/you/private-ledger.git)
        ledger_remote: String,
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon base URL (falls back to local config if daemon is stopped)
        #[arg(long)]
        url: Option<String>,
    },
    /// Remove a repository's private ledger redirect (revert to its own refs/tuhdoo/data)
    Unmap {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon base URL (falls back to local config if daemon is stopped)
        #[arg(long)]
        url: Option<String>,
    },
    /// Force an immediate sync of refs/tuhdoo/data with remote
    Sync {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon base URL (falls back to local sync if daemon is stopped)
        #[arg(long)]
        url: Option<String>,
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
        Commands::Serve {
            bind,
            hosted,
            token,
        } => {
            tracing_subscriber::fmt()
                .with_env_filter(
                    EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
                )
                .init();

            let store = Store::open_with_syncer(paths).map_err(|e| e.to_string())?;
            if token.is_some() {
                store.set_runtime_auth_token(token);
            }

            if hosted && store.effective_auth_token().is_none() {
                return Err(
                    "--hosted mode requires a bearer token (pass --token, set TUHDOO_AUTH_TOKEN, or set auth_token in config.toml)"
                        .into(),
                );
            }

            if !hosted && let Ok(cwd) = std::env::current_dir() {
                let _ = store.ensure_repo_by_path(&cwd);
            }

            let bind_addr = bind.unwrap_or_else(|| {
                if hosted {
                    let port = std::env::var("PORT").unwrap_or_else(|_| "7420".to_string());
                    format!("0.0.0.0:{port}")
                } else {
                    store.config_snapshot().bind
                }
            });

            println!(
                "tuhdoo daemon running ({}):",
                if hosted { "hosted" } else { "local" }
            );
            println!("  Web UI:  http://{bind_addr}");
            println!("  MCP URL: http://{bind_addr}/mcp");
            if store.effective_auth_token().is_some() {
                println!("  Auth:    bearer token enabled");
            }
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
            let token = store.effective_auth_token();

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
            labels,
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
            let token = env_or_config_token(cfg.auth_token);

            // Try talking to the running daemon first so open browser tabs update live via SSE.
            let client = Client::new();
            let resolved_epic = resolve_epic_via_http(
                &client,
                &base_url,
                token.as_deref(),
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
                    "labels": labels,
                }));
            if let Some(ref tok) = token {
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
                        labels,
                    },
                )
                .map_err(|e| e.to_string())?;
            println!(
                "Created {} ({:?}) — {} (local; daemon not running)",
                created.task.display_id, created.task.status, created.task.title
            );
            Ok(())
        }

        Commands::Repo { action } => handle_repo_command(paths, action).await,

        Commands::ImportV0 {
            source_ref,
            source,
            repo,
            dry_run,
        } => {
            let repo_arg = resolve_repo_arg(repo)?;
            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let report = store
                .import_v0(&repo_arg, source.as_deref(), &source_ref, dry_run)
                .map_err(|e| e.to_string())?;
            if dry_run {
                println!(
                    "Dry run ({source_ref}): {} events -> {} tasks, {} notes, {} escalations, {} labels (no changes written)",
                    report.events_read,
                    report.tasks_imported,
                    report.notes_imported,
                    report.escalations_imported,
                    report.labels_imported
                );
            } else {
                println!(
                    "Imported {} tasks, {} notes, {} escalations, and {} labels from {} ({} v0 events)",
                    report.tasks_imported,
                    report.notes_imported,
                    report.escalations_imported,
                    report.labels_imported,
                    source_ref,
                    report.events_read
                );
                println!(
                    "Run `tuhdoo repo sync` (or let the daemon push) to sync refs/tuhdoo/data."
                );
            }
            Ok(())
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
            mcp_proxy::run_stdio_proxy(&endpoint, default_repo, env_or_config_token(cfg.auth_token))
                .await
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

async fn handle_repo_command(paths: StorePaths, action: RepoAction) -> Result<(), String> {
    let cfg = tuhdoo_store::DaemonConfig::load_or_create(&paths.config_path)
        .map_err(|e| e.to_string())?;
    let token = env_or_config_token(cfg.auth_token);
    let client = Client::new();

    match action {
        RepoAction::List { url } => {
            let base_url = url.unwrap_or_else(|| format!("http://{}", cfg.bind));
            let mut req = client.get(format!("{base_url}/api/v1/repos"));
            if let Some(ref tok) = token {
                req = req.bearer_auth(tok);
            }
            if let Ok(resp) = req.send().await
                && resp.status().is_success()
                && let Ok(repos) = resp.json::<Vec<Value>>().await
            {
                if repos.is_empty() {
                    println!("No repositories registered yet.");
                    return Ok(());
                }
                for r in repos {
                    let ledger = r["ledger_remote"]
                        .as_str()
                        .map(|u| format!(" -> ledger: {u}"))
                        .unwrap_or_default();
                    println!(
                        "{} [{}] ({}){}",
                        r["id"].as_str().unwrap_or("?"),
                        r["prefix"].as_str().unwrap_or("?"),
                        r["local_path"].as_str().unwrap_or(""),
                        ledger
                    );
                }
                return Ok(());
            }

            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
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
            url,
        } => {
            let repo_arg = resolve_repo_arg(repo)?;
            let base_url = url.unwrap_or_else(|| format!("http://{}", cfg.bind));
            if let Some(id) =
                resolve_or_attach_via_http(&client, &base_url, token.as_deref(), &repo_arg).await
            {
                let mut req = client
                    .patch(format!("{base_url}/api/v1/repos/{id}"))
                    .json(&json!({ "ledger_remote": ledger_remote }));
                if let Some(ref tok) = token {
                    req = req.bearer_auth(tok);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        let view: Value = resp.json().await.map_err(|e| e.to_string())?;
                        println!(
                            "Mapped {} -> {} (live daemon updated)",
                            view["id"].as_str().unwrap_or(&id),
                            view["ledger_remote"].as_str().unwrap_or("")
                        );
                        return Ok(());
                    }
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("daemon returned error: {body}"));
                }
            }

            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let view = store
                .set_ledger_mapping(&repo_arg, Some(ledger_remote))
                .map_err(|e| e.to_string())?;
            println!(
                "Mapped {} -> {} (local; daemon not running)",
                view.id,
                view.ledger_remote.as_deref().unwrap_or("")
            );
            Ok(())
        }

        RepoAction::Unmap { repo, url } => {
            let repo_arg = resolve_repo_arg(repo)?;
            let base_url = url.unwrap_or_else(|| format!("http://{}", cfg.bind));
            if let Some(id) =
                resolve_or_attach_via_http(&client, &base_url, token.as_deref(), &repo_arg).await
            {
                let mut req = client
                    .patch(format!("{base_url}/api/v1/repos/{id}"))
                    .json(&json!({ "ledger_remote": null }));
                if let Some(ref tok) = token {
                    req = req.bearer_auth(tok);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        println!("Unmapped private ledger for {id} (live daemon updated)");
                        return Ok(());
                    }
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("daemon returned error: {body}"));
                }
            }

            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let view = store
                .set_ledger_mapping(&repo_arg, None)
                .map_err(|e| e.to_string())?;
            println!(
                "Unmapped private ledger for {} (local; daemon not running)",
                view.id
            );
            Ok(())
        }

        RepoAction::Sync { repo, url } => {
            let repo_arg = resolve_repo_arg(repo)?;
            let base_url = url.unwrap_or_else(|| format!("http://{}", cfg.bind));
            if let Some(id) =
                resolve_or_attach_via_http(&client, &base_url, token.as_deref(), &repo_arg).await
            {
                let mut req = client.post(format!("{base_url}/api/v1/repos/{id}/sync"));
                if let Some(ref tok) = token {
                    req = req.bearer_auth(tok);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        let body: Value = resp.json().await.map_err(|e| e.to_string())?;
                        println!(
                            "Sync {id}: {} (via daemon)",
                            body["outcome"].as_str().unwrap_or("ok")
                        );
                        return Ok(());
                    }
                    let body = resp.text().await.unwrap_or_default();
                    return Err(format!("daemon returned error: {body}"));
                }
            }

            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let outcome = store
                .sync_repo(&repo_arg)
                .await
                .map_err(|e| e.to_string())?;
            println!("Sync {repo_arg}: {:?}", outcome);
            Ok(())
        }
    }
}

/// Resolve a repo slug or path against the running daemon (auto-attaching if it's a path/URL).
async fn resolve_or_attach_via_http(
    client: &Client,
    base_url: &str,
    token: Option<&str>,
    repo_arg: &str,
) -> Option<String> {
    let mut list_req = client.get(format!("{base_url}/api/v1/repos"));
    if let Some(tok) = token {
        list_req = list_req.bearer_auth(tok);
    }
    let resp = list_req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let repos = resp.json::<Vec<Value>>().await.ok()?;
    if let Some(existing) = repos.iter().find(|r| {
        r["id"]
            .as_str()
            .map(|s| s.eq_ignore_ascii_case(repo_arg))
            .unwrap_or(false)
            || r["name"]
                .as_str()
                .map(|s| s.eq_ignore_ascii_case(repo_arg))
                .unwrap_or(false)
            || r["local_path"].as_str() == Some(repo_arg)
    }) {
        return existing["id"].as_str().map(ToOwned::to_owned);
    }

    // Try attaching path/URL on the running daemon
    let mut attach_req = client
        .post(format!("{base_url}/api/v1/repos"))
        .json(&json!({ "path": repo_arg }));
    if let Some(tok) = token {
        attach_req = attach_req.bearer_auth(tok);
    }
    let attached = attach_req.send().await.ok()?;
    if !attached.status().is_success() {
        return None;
    }
    let view = attached.json::<Value>().await.ok()?;
    view["id"].as_str().map(ToOwned::to_owned)
}

fn env_or_config_token(config_token: Option<String>) -> Option<String> {
    std::env::var("TUHDOO_AUTH_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or(config_token)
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
