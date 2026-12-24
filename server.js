import dotenv from "dotenv";
dotenv.config();
import http from "http";
import { WebSocketServer } from "ws";
import app from "./app.js";
import { handleStreamConnection } from "./services/speechStream.js";

// Local development server (npm start). Production runs on Cloudflare Workers: worker.js serves the same app.
const PORT= process.env.PORT||3000;

// Live streaming dictation — the bubble's real-time mic pipeline. Shares the
// same HTTP port as Express; only /api/speech-stream upgrades are accepted.
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url, "http://internal");
    if (pathname === "/api/speech-stream") {
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    } else {
        socket.destroy();
    }
});

wss.on("connection", handleStreamConnection);

server.listen(PORT, ()=>{
    console.log(`Server is running on port ${PORT}`);
});

