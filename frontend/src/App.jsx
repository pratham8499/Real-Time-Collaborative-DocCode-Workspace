import "./App.css";
import { Editor } from "@monaco-editor/react";
import { MonacoBinding } from "y-monaco";
import { useRef, useMemo, useState, useEffect } from "react";
import * as Y from "yjs";
import { SocketIOProvider } from "y-socket.io";
import Quill from "quill";
import "quill/dist/quill.snow.css";
import { QuillBinding } from "y-quill";
import QuillCursors from "quill-cursors";
import axios from "axios";
import JSZip from "jszip";
import { saveAs } from "file-saver";
import html2pdf from "html2pdf.js";

Quill.register("modules/cursors", QuillCursors);

// Helper to generate a consistent color based on username
const getColor = (username) => {
  const colors = [
    '#f87171', '#fb923c', '#fbbf24', '#a3e635', '#4ade80', 
    '#34d399', '#2dd4bf', '#38bdf8', '#60a5fa', '#818cf8', 
    '#a78bfa', '#c084fc', '#e879f9', '#f472b6', '#fb7185'
  ];
  let hash = 0;
  for (let i = 0; i < username.length; i++) {
    hash = username.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
};

const getLanguageFromFile = (filename) => {
  if (!filename) return "javascript";
  const ext = filename.split('.').pop().toLowerCase();
  switch (ext) {
    case 'js':
    case 'jsx': return 'javascript';
    case 'ts':
    case 'tsx': return 'typescript';
    case 'py': return 'python';
    case 'cpp':
    case 'c':
    case 'h': return 'cpp';
    case 'java': return 'java';
    case 'cs': return 'csharp';
    case 'html': return 'html';
    case 'css': return 'css';
    case 'json': return 'json';
    case 'md': return 'markdown';
    case 'sql': return 'sql';
    default: return 'plaintext';
  }
};

function App() {
  const editorRef = useRef(null);
  const currentBindingRef = useRef(null);
  const quillContainerRef = useRef(null);
  const quillInstanceRef = useRef(null);
  const quillBindingRef = useRef(null);

  const [username, setUsername] = useState(() => {
    return new URLSearchParams(window.location.search).get("username") || "";
  });
  const [roomId, setRoomId] = useState(() => {
    return new URLSearchParams(window.location.search).get("roomId") || Math.random().toString(36).substring(2, 9);
  });
  
  const [hasJoined, setHasJoined] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    return !!(urlParams.get("username") && urlParams.get("roomId"));
  });

  const [users, setUsers] = useState([]);
  
  // Feature states
  const [activeTab, setActiveTab] = useState("code"); // 'code' or 'doc'
  const [output, setOutput] = useState("");
  const [isRunning, setIsRunning] = useState(false);

  const [files, setFiles] = useState([]);
  const [activeFile, setActiveFile] = useState("");
  const [newFileName, setNewFileName] = useState("");
  const [newFileExt, setNewFileExt] = useState(".js");
  const [isCreatingFile, setIsCreatingFile] = useState(false);

  // Shared YJS document
  const ydoc = useMemo(() => new Y.Doc(), []);
  
  // Shared data structures
  const yFiles = useMemo(() => ydoc.getMap("files"), [ydoc]);
  const yXmlText = useMemo(() => ydoc.getText("quill"), [ydoc]);
  
  // Connect only after joining
  const provider = useMemo(() => {
    if (!hasJoined) return null;
    return new SocketIOProvider(
      "http://localhost:3000",
      roomId,
      ydoc,
      {
        autoConnect: true,
      }
    );
  }, [ydoc, hasJoined, roomId]);

  // Observe files changes
  useEffect(() => {
    if (!hasJoined) return;
    const updateFilesList = () => {
      const fileKeys = Array.from(yFiles.keys());
      setFiles([...fileKeys].sort());
      
      // Auto-select file if none is selected
      if (fileKeys.length > 0) {
        setActiveFile((prevActive) => {
          if (!prevActive || !fileKeys.includes(prevActive)) {
             return fileKeys.includes("main.cpp") ? "main.cpp" : fileKeys[0];
          }
          return prevActive;
        });
      }
    };

    yFiles.observe(updateFilesList);
    updateFilesList(); // Initial call
    return () => yFiles.unobserve(updateFilesList);
  }, [yFiles, hasJoined]);

  // Default file creation on first sync
  useEffect(() => {
    if (!hasJoined || !provider) return;
    const handleSync = (isSynced) => {
      if (isSynced && Array.from(yFiles.keys()).length === 0) {
        const defaultText = new Y.Text("// Welcome to CodeSync AI!\n#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << \"Hello World!\";\n    return 0;\n}\n");
        yFiles.set("main.cpp", defaultText);
      }
    };
    provider.on("synced", handleSync);
    return () => provider.off("synced", handleSync);
  }, [hasJoined, provider, yFiles]);

  const handleCreateFile = (e) => {
    e.preventDefault();
    if (!newFileName.trim()) return;
    let baseName = newFileName.trim();
    // Strip user-typed extension if they typed one
    if (baseName.includes(".")) {
      baseName = baseName.split(".")[0];
    }
    const finalFileName = baseName + newFileExt;
    
    if (!yFiles.has(finalFileName)) {
      yFiles.set(finalFileName, new Y.Text(""));
    }
    setActiveFile(finalFileName);
    setNewFileName("");
    setNewFileExt(".js");
    setIsCreatingFile(false);
  };

  const handleDeleteFile = (e, fileName) => {
    e.stopPropagation();
    if (window.confirm(`Are you sure you want to delete ${fileName}?`)) {
      yFiles.delete(fileName);
      if (activeFile === fileName) {
        const remainingFiles = Array.from(yFiles.keys());
        setActiveFile(remainingFiles.length > 0 ? remainingFiles[0] : "");
      }
    }
  };

  const bindEditor = () => {
    if (!editorRef.current || !provider || !activeFile) return;

    if (currentBindingRef.current) {
      currentBindingRef.current.destroy();
      currentBindingRef.current = null;
    }

    const yText = yFiles.get(activeFile);
    if (yText) {
      currentBindingRef.current = new MonacoBinding(
        yText,
        editorRef.current.getModel(),
        new Set([editorRef.current]),
        provider.awareness
      );
    }
  };

  const handleMount = (editor) => {
    editorRef.current = editor;
    bindEditor();
  };

  // Re-bind when activeFile changes
  useEffect(() => {
    bindEditor();
    return () => {
      if (currentBindingRef.current) {
        currentBindingRef.current.destroy();
        currentBindingRef.current = null;
      }
    };
  }, [activeFile, yFiles, provider]);

  // Bind Quill
  useEffect(() => {
    if (!hasJoined || !provider || activeTab !== 'doc') return;

    if (!quillInstanceRef.current && quillContainerRef.current) {
      quillInstanceRef.current = new Quill(quillContainerRef.current, {
        theme: "snow",
        placeholder: "Start collaborating on a document...",
        modules: {
          cursors: true,
          toolbar: [
            [{ 'header': [1, 2, 3, false] }],
            ['bold', 'italic', 'underline', 'strike'],
            [{'list': 'ordered'}, {'list': 'bullet'}],
            ['link', 'image', 'code-block'],
            ['clean']
          ]
        }
      });
    }

    if (quillInstanceRef.current && !quillBindingRef.current) {
      try {
        quillBindingRef.current = new QuillBinding(yXmlText, quillInstanceRef.current, provider.awareness);
      } catch (e) {
        console.error("Failed to bind Quill to Yjs:", e);
      }
    }

    return () => {
      if (quillBindingRef.current) {
        quillBindingRef.current.destroy();
        quillBindingRef.current = null;
      }
      quillInstanceRef.current = null;
    };
  }, [hasJoined, provider, yXmlText, activeTab]);

  // Code Execution
  const handleRunCode = async () => {
    if (!editorRef.current || !activeFile) return;
    const sourceCode = editorRef.current.getValue();
    if (!sourceCode.trim()) return;

    setIsRunning(true);
    setOutput("Running...\n");

    try {
      const response = await axios.post("http://localhost:3000/execute", {
        language: getLanguageFromFile(activeFile),
        code: sourceCode
      });
      
      const { output: runOutput, stderr } = response.data;
      let finalOutput = "";
      if (stderr) {
        finalOutput += stderr + "\n";
      }
      if (runOutput) {
        finalOutput += runOutput;
      }
      setOutput(finalOutput || "Execution finished with no output.");
    } catch (error) {
      setOutput("Error executing code: " + (error.response?.data?.error || error.response?.data?.message || error.message));
    } finally {
      setIsRunning(false);
    }
  };

  // Download Workspace / Doc
  const handleDownload = () => {
    if (activeTab === 'code') {
      const zip = new JSZip();
      const folder = zip.folder("workspace");
      for (const [fileName, yText] of yFiles.entries()) {
        folder.file(fileName, yText.toString());
      }
      zip.generateAsync({ type: "blob" }).then((content) => {
        saveAs(content, "CodeSync_Workspace.zip");
      });
    } else if (activeTab === 'doc') {
      if (!quillInstanceRef.current) return;
      const htmlContent = quillInstanceRef.current.root.innerHTML;
      
      const wrapper = document.createElement("div");
      wrapper.innerHTML = htmlContent;
      wrapper.style.padding = "40px";
      wrapper.style.fontFamily = "'Inter', sans-serif";
      wrapper.style.fontSize = "16px";
      wrapper.style.lineHeight = "1.6";
      wrapper.style.color = "#000";
      
      const opt = {
        margin:       0.5,
        filename:     'CodeSync_Document.pdf',
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2 },
        jsPDF:        { unit: 'in', format: 'letter', orientation: 'portrait' }
      };
      
      html2pdf().set(opt).from(wrapper).save();
    }
  };

  // Join Form Submit
  const handleJoin = (e) => {
    e.preventDefault();
    const enteredUsername = e.target.username.value;
    const enteredRoomId = e.target.roomId.value;

    setUsername(enteredUsername);
    setRoomId(enteredRoomId);
    setHasJoined(true);

    window.history.pushState(
      {},
      "",
      `?roomId=${enteredRoomId}&username=${enteredUsername}`
    );
  };

  // Awareness/users presence syncing
  useEffect(() => {
    if (!hasJoined || !provider) return;

    const color = getColor(username);

    provider.awareness.setLocalStateField("user", {
      username,
      color
    });

    const updateUsers = () => {
      const states = Array.from(provider.awareness.getStates().values());
      setUsers(
        states
          .filter((state) => state.user && state.user.username)
          .map((state) => state.user)
      );
    };

    updateUsers();
    provider.awareness.on("change", updateUsers);

    return () => {
      provider.awareness.off("change", updateUsers);
    };
  }, [hasJoined, provider, username]);

  // Username screen
  if (!hasJoined) {
    return (
      <main className="min-h-screen w-full bg-gradient-to-br from-gray-900 via-gray-950 to-black flex items-center justify-center p-4">
        <div className="bg-gray-800/50 backdrop-blur-xl p-8 rounded-2xl border border-gray-700/50 shadow-2xl w-full max-w-md">
          <div className="mb-8 text-center">
            <h1 className="text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-emerald-400 tracking-tight mb-2">
              CodeSync AI
            </h1>
            <p className="text-gray-400">Real-Time Collaborative Workspace</p>
          </div>

          <form onSubmit={handleJoin} className="flex flex-col gap-5">
            <div>
              <label className="block text-sm font-medium text-gray-400 mb-1">Username</label>
              <input
                type="text"
                placeholder="e.g. Alex"
                defaultValue={username}
                className="w-full p-3 rounded-lg bg-gray-900/50 border border-gray-700 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                name="username"
                required
              />
            </div>
            
            <div>
              <label className="block text-sm font-medium text-gray-400 mb-1">Workspace ID</label>
              <input
                type="text"
                placeholder="e.g. my-awesome-project"
                defaultValue={roomId}
                className="w-full p-3 rounded-lg bg-gray-900/50 border border-gray-700 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all font-mono"
                name="roomId"
                required
              />
            </div>

            <button className="mt-2 w-full p-3 rounded-lg bg-gradient-to-r from-blue-500 to-emerald-500 text-white font-bold hover:from-blue-600 hover:to-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 focus:ring-offset-gray-900 transition-all transform hover:scale-[1.02] active:scale-[0.98] shadow-lg">
              Join Workspace
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <main className="h-screen w-full bg-gray-950 flex flex-col text-white font-sans">
      {/* Header */}
      <header className="h-14 border-b border-gray-800 bg-gray-900 flex items-center justify-between px-6 shrink-0">
        <div className="flex items-center gap-4">
          <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-blue-400 to-emerald-400">
            CodeSync AI
          </h1>
          <div className="h-4 w-px bg-gray-700"></div>
          <div className="flex items-center gap-2 text-sm text-gray-400 bg-gray-800 px-3 py-1 rounded-md border border-gray-700">
            <svg className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" /></svg>
            <span className="font-mono">{roomId}</span>
          </div>
          
          {/* View Toggle */}
          <div className="ml-4 flex items-center gap-1 bg-gray-950 p-1 rounded-lg border border-gray-800">
            <button 
              onClick={() => setActiveTab("code")}
              className={`px-4 py-1 text-sm font-medium rounded-md transition-all ${activeTab === 'code' ? 'bg-gray-800 text-white shadow-md border border-gray-700' : 'text-gray-400 hover:text-gray-200'}`}
            >
              Code
            </button>
            <button 
              onClick={() => setActiveTab("doc")}
              className={`px-4 py-1 text-sm font-medium rounded-md transition-all ${activeTab === 'doc' ? 'bg-gray-800 text-white shadow-md border border-gray-700' : 'text-gray-400 hover:text-gray-200'}`}
            >
              Doc
            </button>
          </div>
        </div>
        
        <div className="flex items-center gap-3">
          <div className="flex -space-x-2">
            {users.slice(0, 5).map((user, index) => (
              <div 
                key={index} 
                className="w-8 h-8 rounded-full border-2 border-gray-900 flex items-center justify-center text-xs font-bold shadow-sm"
                style={{ backgroundColor: user.color, color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,0.5)' }}
                title={user.username}
              >
                {user.username.charAt(0).toUpperCase()}
              </div>
            ))}
            {users.length > 5 && (
              <div className="w-8 h-8 rounded-full border-2 border-gray-900 bg-gray-800 flex items-center justify-center text-xs font-bold text-gray-300">
                +{users.length - 5}
              </div>
            )}
          </div>

          {activeTab === 'code' && (
            <button 
              onClick={handleRunCode}
              disabled={isRunning}
              className={`ml-2 px-4 py-1.5 text-sm font-bold rounded-md transition-colors flex items-center gap-2 shadow-lg ${isRunning ? 'bg-emerald-600/50 text-emerald-200 cursor-not-allowed' : 'bg-emerald-500 hover:bg-emerald-600 text-white cursor-pointer'}`}
            >
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z" clipRule="evenodd" /></svg>
              {isRunning ? 'Running...' : 'Run Code'}
            </button>
          )}

          <button 
            onClick={handleDownload}
            className="ml-2 px-3 py-1.5 text-sm font-medium bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-md transition-colors flex items-center gap-2 cursor-pointer"
            title={activeTab === 'code' ? 'Download Code Workspace as ZIP' : 'Download Document as PDF'}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
            Download
          </button>

          <button 
            onClick={() => {
              navigator.clipboard.writeText(window.location.href);
              alert("Workspace link copied!");
            }}
            className="ml-2 px-3 py-1.5 text-sm font-medium bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-md transition-colors flex items-center gap-2 cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
            Share
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar */}
        <aside className="w-64 bg-gray-900 border-r border-gray-800 flex flex-col shrink-0">
          
          {/* File Explorer */}
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-4 border-b border-gray-800 flex items-center justify-between">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                Explorer
              </h2>
              <button 
                onClick={() => setIsCreatingFile(true)}
                className="text-gray-400 hover:text-emerald-400 transition-colors"
                title="New File"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto p-2">
              {isCreatingFile && (
                <form onSubmit={handleCreateFile} className="mb-2 px-2 flex gap-1">
                  <input
                    autoFocus
                    type="text"
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    placeholder="filename"
                    className="w-full bg-gray-950 border border-emerald-500 text-sm text-white px-2 py-1 rounded outline-none"
                  />
                  <select 
                    value={newFileExt}
                    onChange={(e) => setNewFileExt(e.target.value)}
                    className="bg-gray-950 border border-emerald-500 text-xs text-emerald-400 px-1 py-1 rounded outline-none cursor-pointer"
                  >
                    <option value=".js">.js (Node)</option>
                    <option value=".py">.py (Python)</option>
                    <option value=".cpp">.cpp (C++)</option>
                    <option value=".c">.c (C)</option>
                    <option value=".html">.html</option>
                    <option value=".css">.css</option>
                  </select>
                  <button type="submit" className="hidden" />
                </form>
              )}
              <ul className="space-y-1">
                {files.map(file => (
                  <li key={file} className="flex group relative">
                    <button
                      onClick={() => setActiveFile(file)}
                      className={`flex-1 text-left px-3 py-1.5 rounded-md text-sm transition-colors flex items-center gap-2 ${activeFile === file ? 'bg-gray-800 text-emerald-400 font-medium' : 'text-gray-400 hover:bg-gray-800/50 hover:text-gray-200'}`}
                    >
                      <svg className="w-4 h-4 opacity-70 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                      <span className="truncate pr-6">{file}</span>
                    </button>
                    <button 
                      onClick={(e) => handleDeleteFile(e, file)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-500 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Delete File"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Collaborators */}
          <div className="h-1/3 flex flex-col border-t border-gray-800">
            <div className="p-4 border-b border-gray-800">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                Collaborators ({users.length})
              </h2>
            </div>
            <ul className="flex-1 overflow-y-auto p-2 space-y-1">
              {users.map((user, index) => (
                <li
                  key={index}
                  className="flex items-center gap-3 p-2 hover:bg-gray-800 rounded-lg transition-colors group"
                >
                  <div 
                    className="w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold shrink-0"
                    style={{ backgroundColor: user.color, color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,0.5)' }}
                  >
                    {user.username.charAt(0).toUpperCase()}
                  </div>
                  <span className="text-sm text-gray-300 group-hover:text-white truncate flex-1">
                    {user.username} {user.username === username && <span className="text-gray-500 text-xs ml-1">(You)</span>}
                  </span>
                  <div 
                    className="w-2 h-2 rounded-full shadow-[0_0_8px_rgba(0,0,0,0.5)]" 
                    style={{ backgroundColor: user.color, boxShadow: `0 0 8px ${user.color}` }}
                  ></div>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* Main Content Area */}
        <section className="flex-1 relative flex flex-col bg-[#1e1e1e]">
          {activeTab === 'code' ? (
            <div key="code-view" className="flex-1 flex flex-col overflow-hidden">
              {activeFile ? (
                <div className="flex-1 relative">
                  <Editor
                    height="100%"
                    path={activeFile} // This creates isolated models per file!
                    language={getLanguageFromFile(activeFile)}
                    theme="vs-dark"
                    onMount={handleMount}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 14,
                      fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
                      padding: { top: 16 },
                      cursorBlinking: "smooth",
                      cursorSmoothCaretAnimation: "on",
                      smoothScrolling: true,
                    }}
                  />
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-gray-500">
                  <svg className="w-16 h-16 mb-4 opacity-50" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2" /></svg>
                  <p>Select or create a file to start coding</p>
                </div>
              )}
              
              {/* Terminal Output Panel */}
              <div className="h-48 bg-gray-950 border-t border-gray-800 flex flex-col shrink-0 shadow-2xl">
                <div className="px-4 py-2 bg-gray-900 border-b border-gray-800 flex justify-between items-center text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  <span className="flex items-center gap-2">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                    Terminal Output
                  </span>
                  {output && (
                    <button onClick={() => setOutput("")} className="hover:text-gray-300 flex items-center gap-1 transition-colors">
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex-1 p-4 overflow-y-auto font-mono text-sm text-gray-300 whitespace-pre-wrap selection:bg-gray-700">
                  {output || <span className="text-gray-600 italic">Click 'Run Code' to see output here...</span>}
                </div>
              </div>
            </div>
          ) : (
            <div key="doc-view" className="flex-1 bg-white overflow-hidden flex flex-col relative">
              <style>{`
                .ql-container { font-size: 16px; border: none !important; flex: 1; overflow-y: auto; font-family: 'Inter', system-ui, sans-serif !important; }
                .ql-toolbar { border: none !important; border-bottom: 1px solid #e5e7eb !important; background: #f9fafb; padding: 12px 24px !important; }
                .ql-editor { padding: 40px 10%; min-height: 100%; color: #111827; }
                .ql-cursor-caret { border-left-width: 2px; }
              `}</style>
              <div ref={quillContainerRef} className="flex-1" />
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

export default App;