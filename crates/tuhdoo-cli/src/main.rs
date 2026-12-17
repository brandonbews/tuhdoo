use clap::{Parser, Subcommand};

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
    /// Run the single user-level tuhdoo daemon
    Serve {
        /// Bind address (e.g. 127.0.0.1:7420)
        #[arg(long, default_value = tuhdoo_server::DEFAULT_BIND)]
        bind: String,
    },
    /// Open the embedded Web App in your browser
    Open,
    /// Print version and storage ref info
    Info,
}

fn main() {
    let cli = Cli::parse();
    match cli.command {
        Commands::Serve { bind } => {
            println!(
                "tuhdoo v2 daemon scaffold (bind={bind}, ref={})",
                tuhdoo_core::DATA_REF
            );
        }
        Commands::Open => {
            println!("http://{}", tuhdoo_server::DEFAULT_BIND);
        }
        Commands::Info => {
            println!(
                "tuhdoo {} (schema v{}, ref {})",
                env!("CARGO_PKG_VERSION"),
                tuhdoo_core::SCHEMA_VERSION,
                tuhdoo_core::DATA_REF
            );
        }
    }
}
