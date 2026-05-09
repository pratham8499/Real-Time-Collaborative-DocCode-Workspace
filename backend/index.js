import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { YSocketIO } from "y-socket.io/dist/server";
import { exec } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";

const execPromise = promisify(exec);

const app = express();
const httpServer = createServer(app);

httpServer.listen(3000, () => {
  console.log("Server is running on port 3000");
});

const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});
//
io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
  });
});
//
const ySocketIO = new YSocketIO(io);

const storagePath = path.join(process.cwd(), "storage");
if (!fs.existsSync(storagePath)) {
  fs.mkdirSync(storagePath);
}

// Enable database persistence for all documents
try {
  ySocketIO.initLevelDB(storagePath);
  console.log("LevelDB Persistence Initialized at", storagePath);
} catch (e) {
  console.error("Failed to initialize LevelDB", e);
}

ySocketIO.initialize();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// health check router
app.get("/health", (req, res) => {
  res.status(200).json({
    message: "ok",
    timestamp: new Date().toISOString(),
    success: true,
  });
});

app.get("/", (req, res) => {
  res.status(200).json({
    message: "Hello World from the backend !",
    timestamp: new Date().toISOString(),
    success: true,
  });
});

app.post("/execute", async (req, res) => {
  const { language, code } = req.body;
  if (!code) {
    return res.status(400).json({ error: "No code provided" });
  }

  const fileName = `temp_${Date.now()}`;
  let filePath = "";
  let exePath = "";
  let command = "";

  try {
    if (language === "javascript" || language === "typescript") {
      filePath = path.join(process.cwd(), `${fileName}.js`);
      fs.writeFileSync(filePath, code);
      command = `node "${filePath}"`;
    } else if (language === "python") {
      filePath = path.join(process.cwd(), `${fileName}.py`);
      fs.writeFileSync(filePath, code);
      command = `python "${filePath}"`;
    } else if (language === "cpp" || language === "c") {
      filePath = path.join(process.cwd(), `${fileName}.cpp`);
      exePath = path.join(process.cwd(), `${fileName}.exe`);
      fs.writeFileSync(filePath, code);
      command = `g++ "${filePath}" -o "${exePath}" && "${exePath}"`;
    } else {
      return res.status(400).json({ error: `Language '${language}' is not supported for local execution in this demo.` });
    }

    const { stdout, stderr } = await execPromise(command, { timeout: 10000 });
    res.json({ output: stdout, stderr: stderr });
  } catch (error) {
    res.json({ output: error.stdout, stderr: error.stderr || error.message });
  } finally {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    if (exePath && fs.existsSync(exePath)) {
      fs.unlinkSync(exePath);
    }
  }
});
