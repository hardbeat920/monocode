use pulsecode_cli::run;

fn main() {
    std::process::exit(run(std::env::args().skip(1).collect()));
}
