mod mcp_proxy;
mod service;

use clap::{Parser, Subcommand};
use reqwest::{Client, Response, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::{Command, ExitCode};
use tracing_subscriber::EnvFilter;
use tuhdoo_core::{DATA_REF, Priority, SCHEMA_VERSION, TaskStatus};
use tuhdoo_git::GitRepo;
use tuhdoo_store::{CreateTaskInput, DaemonConfig, Store, StorePaths};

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
        /// Bearer auth token (prefer TUHDOO_AUTH_TOKEN env var or config.toml auth_token; --token is visible in `ps`)
        #[arg(long, env = "TUHDOO_AUTH_TOKEN")]
        token: Option<String>,
        /// Allow binding a non-loopback address without authentication (ignored in --hosted mode)
        #[arg(long)]
        allow_unauthenticated: bool,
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
        /// Epic ULID, display ID (e.g. TUH-E1), or title
        #[arg(long, short = 'e')]
        epic: Option<String>,
        /// Label(s) to tag the task with (repeatable or comma-separated, e.g. -l human,ops)
        #[arg(long = "label", short = 'l', value_delimiter = ',')]
        labels: Vec<String>,
        /// Repository path or slug (defaults to current working directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon URL (skips local offline fallback when specified)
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
        /// Optional separate Git repo path to read the v0 branch from (e.g. ../legacy-repo)
        #[arg(long)]
        source: Option<PathBuf>,
        /// Target repository path or slug (defaults to current working directory)
        #[arg(long)]
        repo: Option<String>,
        /// Preview import counts without writing to refs/tuhdoo/data
        #[arg(long)]
        dry_run: bool,
        /// Daemon base URL (skips local offline fallback when specified)
        #[arg(long)]
        url: Option<String>,
    },

    /// Stdio-to-HTTP MCP proxy for harnesses that do not yet support Streamable HTTP
    Mcp {
        /// MCP endpoint URL (defaults to http://<config.bind>/mcp)
        #[arg(long)]
        url: Option<String>,
        /// Default repository path or slug (defaults to current working directory if inside a Git repo)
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
        /// Bind address (defaults to config.toml bind; saved to config.toml when specified)
        #[arg(long)]
        bind: Option<String>,
        /// Allow binding a non-loopback address without authentication
        #[arg(long)]
        allow_unauthenticated: bool,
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
        /// Daemon base URL (skips local offline fallback when specified)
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
        /// Daemon base URL (skips local offline fallback when specified)
        #[arg(long)]
        url: Option<String>,
    },
    /// Remove a repository's private ledger redirect (revert to its own refs/tuhdoo/data)
    Unmap {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon base URL (skips local offline fallback when specified)
        #[arg(long)]
        url: Option<String>,
    },
    /// Force an immediate sync of refs/tuhdoo/data with remote
    Sync {
        /// Target repository path or slug (defaults to current directory)
        #[arg(long)]
        repo: Option<String>,
        /// Daemon base URL (skips local offline fallback when specified)
        #[arg(long)]
        url: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DaemonTarget {
    base_url: String,
    explicit_url: bool,
}

impl DaemonTarget {
    fn from_args(url: Option<String>, config_bind: &str) -> Self {
        match url {
            Some(u) => Self {
                base_url: normalize_base_url(&u),
                explicit_url: true,
            },
            None => Self {
                base_url: client_base_url_from_bind(config_bind),
                explicit_url: false,
            },
        }
    }

    fn can_fallback_offline(&self) -> bool {
        !self.explicit_url
    }
}

#[derive(Debug)]
enum DaemonCallError {
    /// Transport/connection failure reaching the daemon.
    Unreachable(String),
    /// The daemon responded with a non-2xx status or invalid payload.
    Http(String),
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
struct ImportV0ReportResponse {
    events_read: usize,
    tasks_imported: usize,
    notes_imported: usize,
    escalations_imported: usize,
    labels_imported: usize,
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
            allow_unauthenticated,
        } => {
            let cfg =
                DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
            let bind_addr = bind.unwrap_or_else(|| {
                if hosted {
                    let port = std::env::var("PORT").unwrap_or_else(|_| "7420".to_string());
                    format!("0.0.0.0:{port}")
                } else {
                    cfg.bind.clone()
                }
            });
            let parsed_addr = service::parse_bind_addr(&bind_addr)?;
            let canonical_bind = parsed_addr.to_string();
            let has_auth_token = normalize_token(token.as_deref())
                .or_else(|| normalize_token(cfg.auth_token.as_deref()))
                .is_some();

            if hosted && !has_auth_token {
                return Err(
                    "--hosted mode requires a bearer token (set TUHDOO_AUTH_TOKEN or auth_token in config.toml; avoid --token as it is visible in `ps`)"
                        .into(),
                );
            }
            service::check_bind_auth_guard(parsed_addr, has_auth_token, allow_unauthenticated)?;

            tracing_subscriber::fmt()
                .with_env_filter(
                    EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
                )
                .init();

            let store = Store::open_with_syncer(paths).map_err(|e| e.to_string())?;
            if token.is_some() {
                store.set_runtime_auth_token(token);
            }

            if !hosted && let Ok(cwd) = std::env::current_dir() {
                let _ = store.ensure_repo_by_path(&cwd);
            }

            println!(
                "tuhdoo daemon running ({}):",
                if hosted { "hosted" } else { "local" }
            );
            println!("  Web UI:  http://{canonical_bind}");
            println!("  MCP URL: http://{canonical_bind}/mcp");
            if store.effective_auth_token().is_some() {
                println!("  Auth:    bearer token enabled");
            }
            tuhdoo_server::serve(store, &canonical_bind)
                .await
                .map_err(|e| e.to_string())
        }

        Commands::Service { action } => match action {
            ServiceAction::Install {
                bind,
                allow_unauthenticated,
            } => {
                let mut cfg =
                    DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
                let raw_bind = bind.as_deref().unwrap_or(&cfg.bind);
                let parsed_addr = service::parse_bind_addr(raw_bind)?;
                let canonical_bind = parsed_addr.to_string();
                let has_config_token = normalize_token(cfg.auth_token.as_deref()).is_some();
                let has_env_token = std::env::var("TUHDOO_AUTH_TOKEN")
                    .ok()
                    .and_then(|s| normalize_token(Some(&s)))
                    .is_some();

                service::check_service_install_auth_guard(
                    parsed_addr,
                    has_config_token,
                    has_env_token,
                    allow_unauthenticated,
                    &paths.config_path,
                )?;

                if bind.is_some() && cfg.bind != canonical_bind {
                    cfg.bind = canonical_bind.clone();
                    cfg.save(&paths.config_path).map_err(|e| e.to_string())?;
                }
                service::install(&canonical_bind, allow_unauthenticated)
            }
            ServiceAction::Uninstall => service::uninstall(),
            ServiceAction::Status => service::status(),
        },

        Commands::Open { url } => {
            let cfg =
                DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
            let target = DaemonTarget::from_args(url, &cfg.bind);
            let token = env_or_config_token(cfg.auth_token);

            if let Ok(cwd) = std::env::current_dir()
                && GitRepo::discover(&cwd).is_ok()
            {
                let client = Client::new();
                let mut req = client
                    .post(format!("{}/api/v1/repos", target.base_url))
                    .json(&json!({ "path": cwd }));
                if let Some(ref tok) = token {
                    req = req.bearer_auth(tok);
                }
                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {}
                    Ok(resp) => {
                        let detail = format_http_error(resp).await;
                        eprintln!(
                            "warning: failed to attach {} via daemon at {}: {detail}",
                            cwd.display(),
                            target.base_url
                        );
                    }
                    Err(e) if target.can_fallback_offline() => {
                        if let Ok(store) = Store::open_offline(paths) {
                            let _ = store.ensure_repo_by_path(&cwd);
                        }
                        eprintln!(
                            "note: daemon does not appear to be listening at {} ({e}; start with `tuhdoo serve` or `tuhdoo service install`)",
                            target.base_url
                        );
                    }
                    Err(e) => {
                        eprintln!(
                            "warning: could not reach daemon at {}: {e}",
                            target.base_url
                        );
                    }
                }
            }
            open_browser(&target.base_url)?;
            println!("Opened {}", target.base_url);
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
            let cfg =
                DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
            let target = DaemonTarget::from_args(url, &cfg.bind);
            let token = env_or_config_token(cfg.auth_token);

            // Try talking to the running daemon first so open browser tabs update live via SSE.
            let client = Client::new();
            let epic_lookup = match resolve_epic_via_http(
                &client,
                &target.base_url,
                token.as_deref(),
                &repo_arg,
                epic.as_deref(),
            )
            .await
            {
                Ok(res) => Some(res),
                Err(DaemonCallError::Http(msg)) => return Err(msg),
                Err(DaemonCallError::Unreachable(msg)) => {
                    if !target.can_fallback_offline() {
                        return Err(msg);
                    }
                    None
                }
            };

            if let Some((resolved_epic, daemon_reached)) = epic_lookup {
                let mut req = client
                    .post(format!("{}/api/v1/tasks", target.base_url))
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

                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let created: Value = resp.json().await.map_err(|e| e.to_string())?;
                        println!(
                            "Created {} ({}) — {}",
                            created["display_id"].as_str().unwrap_or("?"),
                            created["status"].as_str().unwrap_or("?"),
                            created["title"].as_str().unwrap_or("")
                        );
                        return Ok(());
                    }
                    Ok(resp) => return Err(format_http_error(resp).await),
                    Err(e) => {
                        if daemon_reached || !target.can_fallback_offline() {
                            return Err(format!(
                                "could not reach daemon at {}: {e}",
                                target.base_url
                            ));
                        }
                    }
                }
            }

            // Fallback: write directly to local refs/tuhdoo/data only when default local daemon is stopped.
            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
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
            url,
        } => {
            let repo_arg = resolve_repo_arg(repo)?;
            let cfg =
                DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
            let target = DaemonTarget::from_args(url, &cfg.bind);
            let token = env_or_config_token(cfg.auth_token);
            let client = Client::new();

            match resolve_or_attach_via_http(&client, &target.base_url, token.as_deref(), &repo_arg)
                .await
            {
                Ok(repo_id) => {
                    let source_for_daemon = resolve_source_for_daemon(source.as_deref());
                    let mut req = client
                        .post(format!(
                            "{}/api/v1/repos/{repo_id}/import-v0",
                            target.base_url
                        ))
                        .json(&json!({
                            "source": source_for_daemon,
                            "source_ref": source_ref,
                            "dry_run": dry_run,
                        }));
                    if let Some(ref tok) = token {
                        req = req.bearer_auth(tok);
                    }
                    let resp = req.send().await.map_err(|e| {
                        format!(
                            "daemon connection lost during import-v0 at {}: {e}",
                            target.base_url
                        )
                    })?;
                    let status = resp.status();
                    let content_type = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .map(ToOwned::to_owned);
                    let body = resp.text().await.unwrap_or_default();
                    let health_reachable = if status == StatusCode::NOT_FOUND {
                        is_daemon_health_reachable(&client, &target.base_url, token.as_deref())
                            .await
                    } else {
                        false
                    };
                    let report = parse_import_v0_http_response(
                        status,
                        content_type.as_deref(),
                        &body,
                        &target.base_url,
                        health_reachable,
                    )?;
                    print_import_v0_report(&source_ref, dry_run, &report);
                    return Ok(());
                }
                Err(DaemonCallError::Http(msg)) => return Err(msg),
                Err(DaemonCallError::Unreachable(msg)) => {
                    if !target.can_fallback_offline() {
                        return Err(msg);
                    }
                }
            }

            let store = Store::open_offline(paths).map_err(|e| e.to_string())?;
            let report = store
                .import_v0(&repo_arg, source.as_deref(), &source_ref, dry_run)
                .map_err(|e| e.to_string())?;
            print_import_v0_report(
                &source_ref,
                dry_run,
                &ImportV0ReportResponse {
                    events_read: report.events_read,
                    tasks_imported: report.tasks_imported,
                    notes_imported: report.notes_imported,
                    escalations_imported: report.escalations_imported,
                    labels_imported: report.labels_imported,
                },
            );
            Ok(())
        }

        Commands::Mcp { url, repo } => {
            let cfg =
                DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
            let endpoint = match url {
                Some(u) => normalize_base_url(&u),
                None => format!("{}/mcp", client_base_url_from_bind(&cfg.bind)),
            };
            let default_repo = repo.or_else(|| {
                std::env::current_dir()
                    .ok()
                    .filter(|cwd| GitRepo::discover(cwd).is_ok())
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
    let cfg = DaemonConfig::load_or_create(&paths.config_path).map_err(|e| e.to_string())?;
    let token = env_or_config_token(cfg.auth_token);
    let client = Client::new();

    match action {
        RepoAction::List { url } => {
            let target = DaemonTarget::from_args(url, &cfg.bind);
            let mut req = client.get(format!("{}/api/v1/repos", target.base_url));
            if let Some(ref tok) = token {
                req = req.bearer_auth(tok);
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => {
                    let repos: Vec<Value> = resp.json().await.map_err(|e| {
                        format!(
                            "invalid JSON from daemon at {}/api/v1/repos: {e}",
                            target.base_url
                        )
                    })?;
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
                Ok(resp) => return Err(format_http_error(resp).await),
                Err(e) => {
                    if !target.can_fallback_offline() {
                        return Err(format!(
                            "could not reach daemon at {}: {e}",
                            target.base_url
                        ));
                    }
                }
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
            let target = DaemonTarget::from_args(url, &cfg.bind);
            match resolve_or_attach_via_http(&client, &target.base_url, token.as_deref(), &repo_arg)
                .await
            {
                Ok(id) => {
                    let mut req = client
                        .patch(format!("{}/api/v1/repos/{id}", target.base_url))
                        .json(&json!({ "ledger_remote": ledger_remote }));
                    if let Some(ref tok) = token {
                        req = req.bearer_auth(tok);
                    }
                    let resp = req.send().await.map_err(|e| {
                        format!(
                            "daemon connection lost while mapping {id} at {}: {e}",
                            target.base_url
                        )
                    })?;
                    if resp.status().is_success() {
                        let view: Value = resp.json().await.map_err(|e| e.to_string())?;
                        println!(
                            "Mapped {} -> {} (live daemon updated)",
                            view["id"].as_str().unwrap_or(&id),
                            view["ledger_remote"].as_str().unwrap_or("")
                        );
                        return Ok(());
                    }
                    return Err(format_http_error(resp).await);
                }
                Err(DaemonCallError::Http(msg)) => return Err(msg),
                Err(DaemonCallError::Unreachable(msg)) => {
                    if !target.can_fallback_offline() {
                        return Err(msg);
                    }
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
            let target = DaemonTarget::from_args(url, &cfg.bind);
            match resolve_or_attach_via_http(&client, &target.base_url, token.as_deref(), &repo_arg)
                .await
            {
                Ok(id) => {
                    let mut req = client
                        .patch(format!("{}/api/v1/repos/{id}", target.base_url))
                        .json(&json!({ "ledger_remote": null }));
                    if let Some(ref tok) = token {
                        req = req.bearer_auth(tok);
                    }
                    let resp = req.send().await.map_err(|e| {
                        format!(
                            "daemon connection lost while unmapping {id} at {}: {e}",
                            target.base_url
                        )
                    })?;
                    if resp.status().is_success() {
                        println!("Unmapped private ledger for {id} (live daemon updated)");
                        return Ok(());
                    }
                    return Err(format_http_error(resp).await);
                }
                Err(DaemonCallError::Http(msg)) => return Err(msg),
                Err(DaemonCallError::Unreachable(msg)) => {
                    if !target.can_fallback_offline() {
                        return Err(msg);
                    }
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
            let target = DaemonTarget::from_args(url, &cfg.bind);
            match resolve_or_attach_via_http(&client, &target.base_url, token.as_deref(), &repo_arg)
                .await
            {
                Ok(id) => {
                    let mut req =
                        client.post(format!("{}/api/v1/repos/{id}/sync", target.base_url));
                    if let Some(ref tok) = token {
                        req = req.bearer_auth(tok);
                    }
                    let resp = req.send().await.map_err(|e| {
                        format!(
                            "daemon connection lost while syncing {id} at {}: {e}",
                            target.base_url
                        )
                    })?;
                    if resp.status().is_success() {
                        let body: Value = resp.json().await.map_err(|e| e.to_string())?;
                        println!(
                            "Sync {id}: {} (via daemon)",
                            body["outcome"].as_str().unwrap_or("ok")
                        );
                        return Ok(());
                    }
                    return Err(format_http_error(resp).await);
                }
                Err(DaemonCallError::Http(msg)) => return Err(msg),
                Err(DaemonCallError::Unreachable(msg)) => {
                    if !target.can_fallback_offline() {
                        return Err(msg);
                    }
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

/// Strip trailing slashes from a daemon base URL.
pub(crate) fn normalize_base_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

/// Convert a configured bind host:port into a connectable client base URL,
/// rewriting unspecified bind hosts (`0.0.0.0` -> `127.0.0.1`, `[::]` / `::` -> `[::1]`).
pub(crate) fn client_base_url_from_bind(bind: &str) -> String {
    let trimmed = bind.trim().trim_end_matches('/');
    if let Ok(addr) = trimmed.parse::<SocketAddr>() {
        return match addr {
            SocketAddr::V4(v4) if v4.ip().is_unspecified() => {
                format!("http://127.0.0.1:{}", v4.port())
            }
            SocketAddr::V6(v6) if v6.ip().is_unspecified() => {
                format!("http://[::1]:{}", v6.port())
            }
            other => format!("http://{other}"),
        };
    }

    if let Some(port) = trimmed.strip_prefix(":::") {
        format!("http://[::1]:{port}")
    } else if trimmed == "::" || trimmed == "[::]" {
        "http://[::1]".to_string()
    } else if trimmed == "0.0.0.0" {
        "http://127.0.0.1".to_string()
    } else if let Some(rest) = trimmed.strip_prefix("0.0.0.0:") {
        format!("http://127.0.0.1:{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("[::]:") {
        format!("http://[::1]:{rest}")
    } else {
        format!("http://{trimmed}")
    }
}

/// Resolve a repo slug or path against the running daemon (auto-attaching if it's a path/URL).
async fn resolve_or_attach_via_http(
    client: &Client,
    base_url: &str,
    token: Option<&str>,
    repo_arg: &str,
) -> Result<String, DaemonCallError> {
    let mut list_req = client.get(format!("{base_url}/api/v1/repos"));
    if let Some(tok) = token {
        list_req = list_req.bearer_auth(tok);
    }
    let resp = list_req.send().await.map_err(|e| {
        DaemonCallError::Unreachable(format!("could not reach daemon at {base_url}: {e}"))
    })?;
    if !resp.status().is_success() {
        return Err(DaemonCallError::Http(format_http_error(resp).await));
    }
    let repos = resp.json::<Vec<Value>>().await.map_err(|e| {
        DaemonCallError::Http(format!(
            "invalid JSON from daemon at {base_url}/api/v1/repos: {e}"
        ))
    })?;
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
        return existing["id"]
            .as_str()
            .map(ToOwned::to_owned)
            .ok_or_else(|| DaemonCallError::Http("daemon repo entry missing `id`".into()));
    }

    // Try attaching path/URL on the running daemon (GET /repos already succeeded, so never fall back offline).
    let mut attach_req = client
        .post(format!("{base_url}/api/v1/repos"))
        .json(&json!({ "path": repo_arg }));
    if let Some(tok) = token {
        attach_req = attach_req.bearer_auth(tok);
    }
    let attached = attach_req.send().await.map_err(|e| {
        DaemonCallError::Http(format!(
            "daemon connection lost while attaching {repo_arg} at {base_url}: {e}"
        ))
    })?;
    if !attached.status().is_success() {
        return Err(DaemonCallError::Http(format_http_error(attached).await));
    }
    let view = attached.json::<Value>().await.map_err(|e| {
        DaemonCallError::Http(format!(
            "invalid JSON from daemon at {base_url}/api/v1/repos: {e}"
        ))
    })?;
    view["id"]
        .as_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| DaemonCallError::Http("daemon attach response missing `id`".into()))
}

async fn is_daemon_health_reachable(client: &Client, base_url: &str, token: Option<&str>) -> bool {
    let mut req = client.get(format!("{base_url}/api/v1/health"));
    if let Some(tok) = token {
        req = req.bearer_auth(tok);
    }
    matches!(req.send().await, Ok(resp) if resp.status().is_success())
}

fn parse_import_v0_http_response(
    status: StatusCode,
    content_type: Option<&str>,
    body: &str,
    base_url: &str,
    health_reachable: bool,
) -> Result<ImportV0ReportResponse, String> {
    if (status == StatusCode::NOT_FOUND || status == StatusCode::METHOD_NOT_ALLOWED)
        && (status == StatusCode::METHOD_NOT_ALLOWED || health_reachable)
    {
        return Err(format!(
            "the running tuhdoo daemon at {base_url} does not support `import-v0` (HTTP {status}); \
             update and restart the daemon (or stop it to run an offline import) to avoid split-brain"
        ));
    }

    if !status.is_success() {
        return Err(format_http_error_parts(status, body));
    }

    let is_html = content_type
        .map(|ct| ct.to_ascii_lowercase().contains("text/html"))
        .unwrap_or(false);
    let parsed_value = serde_json::from_str::<Value>(body);
    let Ok(val) = parsed_value else {
        if is_html || body.trim_start().starts_with('<') {
            return Err(format!(
                "the running tuhdoo daemon at {base_url} does not support `import-v0` (returned HTML instead of JSON); \
                 update and restart the daemon (or stop it to run an offline import) to avoid split-brain"
            ));
        }
        return Err(format!(
            "daemon at {base_url} returned invalid JSON for import-v0"
        ));
    };

    let target_val = val.get("report").unwrap_or(&val);
    serde_json::from_value::<ImportV0ReportResponse>(target_val.clone()).map_err(|e| {
        format!("daemon at {base_url} returned unexpected import-v0 response shape: {e}")
    })
}

fn print_import_v0_report(source_ref: &str, dry_run: bool, report: &ImportV0ReportResponse) {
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
        println!("Run `tuhdoo repo sync` (or let the daemon push) to sync refs/tuhdoo/data.");
    }
}

fn resolve_source_for_daemon(source: Option<&std::path::Path>) -> Option<String> {
    source.map(|p| {
        if p.is_relative()
            && let Ok(cwd) = std::env::current_dir()
        {
            let joined = cwd.join(p);
            return joined
                .canonicalize()
                .unwrap_or(joined)
                .display()
                .to_string();
        }
        p.display().to_string()
    })
}

async fn format_http_error(resp: Response) -> String {
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    format_http_error_parts(status, &body)
}

fn format_http_error_parts(status: StatusCode, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| body.split_whitespace().collect::<Vec<_>>().join(" "));
    if detail.is_empty() {
        format!("daemon returned HTTP {status}")
    } else {
        format!("daemon returned HTTP {status}: {detail}")
    }
}

fn normalize_token(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn env_or_config_token(config_token: Option<String>) -> Option<String> {
    std::env::var("TUHDOO_AUTH_TOKEN")
        .ok()
        .and_then(|s| normalize_token(Some(&s)))
        .or_else(|| normalize_token(config_token.as_deref()))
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
) -> Result<(Option<String>, bool), DaemonCallError> {
    let Some(needle) = epic_arg.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((None, false));
    };
    let mut req = client
        .get(format!("{base_url}/api/v1/epics"))
        .query(&[("repo", repo_arg)]);
    if let Some(tok) = token {
        req = req.bearer_auth(tok);
    }
    let resp = req.send().await.map_err(|e| {
        DaemonCallError::Unreachable(format!("could not reach daemon at {base_url}: {e}"))
    })?;
    if !resp.status().is_success() {
        return Err(DaemonCallError::Http(format_http_error(resp).await));
    }
    let epics = resp.json::<Vec<Value>>().await.map_err(|e| {
        DaemonCallError::Http(format!(
            "invalid JSON from daemon at {base_url}/api/v1/epics: {e}"
        ))
    })?;
    let resolved = epics
        .iter()
        .find(|e| e["id"].as_str() == Some(needle))
        .or_else(|| {
            epics.iter().find(|e| {
                e["display_id"]
                    .as_str()
                    .map(|d| d.eq_ignore_ascii_case(needle))
                    .unwrap_or(false)
            })
        })
        .or_else(|| {
            epics.iter().find(|e| {
                e["title"]
                    .as_str()
                    .map(|t| t.eq_ignore_ascii_case(needle))
                    .unwrap_or(false)
            })
        })
        .and_then(|e| e["id"].as_str())
        .map(ToOwned::to_owned)
        .or_else(|| Some(needle.to_string()));
    Ok((resolved, true))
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
        .iter()
        .find(|e| e.id == needle)
        .or_else(|| {
            epics
                .iter()
                .find(|e| e.display_id.eq_ignore_ascii_case(needle))
        })
        .or_else(|| epics.iter().find(|e| e.title.eq_ignore_ascii_case(needle)))
    {
        return Ok(Some(found.id.clone()));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_base_urls_and_unspecified_bind_hosts() {
        assert_eq!(
            normalize_base_url("http://127.0.0.1:7420///"),
            "http://127.0.0.1:7420"
        );
        assert_eq!(
            normalize_base_url("  https://tasks.example.com/  "),
            "https://tasks.example.com"
        );

        assert_eq!(
            client_base_url_from_bind("127.0.0.1:7420"),
            "http://127.0.0.1:7420"
        );
        assert_eq!(
            client_base_url_from_bind("0.0.0.0:7420"),
            "http://127.0.0.1:7420"
        );
        assert_eq!(client_base_url_from_bind("[::]:7420"), "http://[::1]:7420");
        assert_eq!(client_base_url_from_bind(":::7420"), "http://[::1]:7420");
        assert_eq!(client_base_url_from_bind("::"), "http://[::1]");
        assert_eq!(
            client_base_url_from_bind("[::1]:7420/"),
            "http://[::1]:7420"
        );
    }

    #[test]
    fn daemon_target_disables_offline_fallback_when_url_is_explicit() {
        let implicit = DaemonTarget::from_args(None, "0.0.0.0:7420");
        assert_eq!(implicit.base_url, "http://127.0.0.1:7420");
        assert!(implicit.can_fallback_offline());

        let explicit =
            DaemonTarget::from_args(Some("https://remote.example.com/".into()), "127.0.0.1:7420");
        assert_eq!(explicit.base_url, "https://remote.example.com");
        assert!(!explicit.can_fallback_offline());
    }

    #[test]
    fn parses_import_v0_responses_and_detects_older_daemon() {
        let flat = parse_import_v0_http_response(
            StatusCode::OK,
            Some("application/json"),
            r#"{"events_read":12,"tasks_imported":5,"notes_imported":3,"escalations_imported":1,"labels_imported":2}"#,
            "http://127.0.0.1:7420",
            false,
        )
        .expect("flat report should parse");
        assert_eq!(
            flat,
            ImportV0ReportResponse {
                events_read: 12,
                tasks_imported: 5,
                notes_imported: 3,
                escalations_imported: 1,
                labels_imported: 2,
            }
        );

        let wrapped = parse_import_v0_http_response(
            StatusCode::OK,
            Some("application/json"),
            r#"{"ok":true,"report":{"events_read":4,"tasks_imported":2,"notes_imported":1,"escalations_imported":0,"labels_imported":1}}"#,
            "http://127.0.0.1:7420",
            false,
        )
        .expect("wrapped report should parse");
        assert_eq!(wrapped.tasks_imported, 2);

        let err_404 = parse_import_v0_http_response(
            StatusCode::NOT_FOUND,
            Some("application/json"),
            r#"{"error":"not found"}"#,
            "http://127.0.0.1:7420",
            true,
        )
        .unwrap_err();
        assert!(err_404.contains("restart the daemon"));

        let err_405 = parse_import_v0_http_response(
            StatusCode::METHOD_NOT_ALLOWED,
            None,
            "",
            "http://127.0.0.1:7420",
            false,
        )
        .unwrap_err();
        assert!(err_405.contains("restart the daemon"));

        let err_html = parse_import_v0_http_response(
            StatusCode::OK,
            Some("text/html; charset=utf-8"),
            "<!doctype html><html><body>SPA</body></html>",
            "http://127.0.0.1:7420",
            false,
        )
        .unwrap_err();
        assert!(err_html.contains("restart the daemon"));

        let err_401 = parse_import_v0_http_response(
            StatusCode::UNAUTHORIZED,
            Some("application/json"),
            r#"{"error":"unauthorized"}"#,
            "http://127.0.0.1:7420",
            false,
        )
        .unwrap_err();
        assert!(err_401.contains("401"));
    }

    #[test]
    fn cli_flags_and_help_text_match_spec() {
        use clap::CommandFactory;

        let parsed = Cli::try_parse_from(["tuhdoo", "service", "install"]).unwrap();
        match parsed.command {
            Commands::Service {
                action:
                    ServiceAction::Install {
                        bind,
                        allow_unauthenticated,
                    },
            } => {
                assert_eq!(bind, None);
                assert!(!allow_unauthenticated);
            }
            _ => panic!("expected Service::Install"),
        }

        let parsed = Cli::try_parse_from([
            "tuhdoo",
            "service",
            "install",
            "--bind",
            "0.0.0.0:7420",
            "--allow-unauthenticated",
        ])
        .unwrap();
        match parsed.command {
            Commands::Service {
                action:
                    ServiceAction::Install {
                        bind,
                        allow_unauthenticated,
                    },
            } => {
                assert_eq!(bind.as_deref(), Some("0.0.0.0:7420"));
                assert!(allow_unauthenticated);
            }
            _ => panic!("expected Service::Install"),
        }

        let parsed = Cli::try_parse_from([
            "tuhdoo",
            "import-v0",
            "--url",
            "http://127.0.0.1:7420/",
            "--dry-run",
        ])
        .unwrap();
        match parsed.command {
            Commands::ImportV0 { url, dry_run, .. } => {
                assert_eq!(url.as_deref(), Some("http://127.0.0.1:7420/"));
                assert!(dry_run);
            }
            _ => panic!("expected ImportV0"),
        }

        let mut cmd = Cli::command();
        let import_help = cmd
            .find_subcommand_mut("import-v0")
            .unwrap()
            .render_help()
            .to_string();
        assert!(!import_help.contains("internal-docs"));
        assert!(import_help.contains("../legacy-repo"));

        let serve_help = cmd
            .find_subcommand_mut("serve")
            .unwrap()
            .render_help()
            .to_string();
        assert!(serve_help.contains("TUHDOO_AUTH_TOKEN"));
        assert!(serve_help.contains("ps"));
        assert!(serve_help.contains("--allow-unauthenticated"));
    }
}
