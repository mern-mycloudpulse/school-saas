// Runs the API on the sample data, on its own port. The real data is not touched and no email is sent.
Object.assign(process.env, { DB_SCHEMA: "demo", PORT: "4100", WEB_URL: "http://localhost:5175", SCHOOL_WEB_URL: "http://localhost:5176" });
require("../src/server");
