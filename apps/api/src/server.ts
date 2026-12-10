import { app } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db.js";
const server = app.listen(config.PORT, "0.0.0.0", () =>
  console.log(`API listening on ${config.PORT}`),
);
process.on("SIGTERM", () => {
  server.close(() => {
    void pool.end();
  });
});
