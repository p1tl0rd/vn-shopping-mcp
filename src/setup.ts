// Process-wide setup. Every entry point (cli, index, login-alias) imports this
// first, so it runs before the modules that read settings from the environment.

// A .env in the working directory, for source checkouts; MCP clients pass
// settings in their own `env` block. Variables already set win, and there is
// usually no file at all.
try {
  process.loadEnvFile();
} catch {
  // No .env to read.
}
