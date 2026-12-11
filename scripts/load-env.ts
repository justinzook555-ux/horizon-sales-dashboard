/**
 * Scripts run on your own computer with the same settings as the app,
 * read from .env.local (never committed). Nothing is printed from it.
 */
for (const file of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // file not present
  }
}
