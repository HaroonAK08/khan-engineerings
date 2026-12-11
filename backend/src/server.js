const dotenvResult = require("dotenv").config();

/**
 * dotenv never overwrites a variable that is already in the environment, which
 * is usually right — but a globally exported ANTHROPIC_API_KEY (from a shell
 * profile or a wrapper script) then silently shadows this project's own, and
 * the assistant talks to the wrong endpoint with no visible error. For the
 * assistant's settings the project's .env is the source of truth.
 */
for (const key of [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "COPILOT_PROVIDER",
  "COPILOT_MODEL",
]) {
  const fromFile = dotenvResult.parsed?.[key];
  if (fromFile !== undefined) process.env[key] = fromFile;
}
const app = require("./app");
const { connectDB } = require("./config/db");

const PORT = Number(process.env.PORT || 5000);
const HOST = process.env.HOST || "0.0.0.0";

connectDB()
  .then(() => {
    app.listen(PORT, HOST, () =>
      console.log(`Server listening on ${HOST}:${PORT}`)
    );

    // Open the assistant's voice sockets in the background. Doing it here means
    // the first spoken reply is as quick as the rest; failing is harmless.
    require("./modules/copilot/copilot.tts")
      .warmUp()
      .catch(() => {});
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });
