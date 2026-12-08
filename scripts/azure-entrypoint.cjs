if (process.env.MAINTENANCE_MODE === "true") {
  const { createServer } = require("node:http");
  const page =
    '<!doctype html><html lang="en"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Internal Server Error</title><h1>Internal Server Error</h1>" +
    "<p>Please try again later.</p></html>";

  const server = createServer((_request, response) => {
    response.writeHead(500, {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(page);
  });

  server.listen(Number.parseInt(process.env.PORT, 10) || 3000, process.env.HOSTNAME || "0.0.0.0");
} else {
  require("./next-server.js");
}
