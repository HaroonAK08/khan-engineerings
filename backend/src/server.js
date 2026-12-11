require("dotenv").config();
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
