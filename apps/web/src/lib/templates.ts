import type { ArtifactKind } from "@atelier/shared";

export interface ArtifactTemplate {
  kind: ArtifactKind;
  label: string;
  ext: string;
  title: string;
  /** A worked example that shows off the format. */
  files: Record<string, string>;
}

/** The least each format needs to render something editable. */
export function blankFiles(kind: ArtifactKind, title: string): Record<string, string> {
  const html = title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  switch (kind) {
    case "markdown":
      return { "index.md": `# ${title}\n\n` };
    case "deck":
      return { "slides.md": `# ${title}\n\n---\n\n## Next slide\n` };
    case "mermaid":
      return { "index.mmd": "flowchart LR\n  A[Start] --> B[Finish]\n" };
    case "svg":
      return {
        "index.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 280">\n  <rect x="40" y="40" width="400" height="200" fill="none" stroke="currentColor" />\n</svg>\n`,
      };
    case "html":
      return {
        "index.html": `<!DOCTYPE html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>${html}</title>\n  </head>\n  <body>\n    <h1>${html}</h1>\n  </body>\n</html>\n`,
      };
    case "react":
      return {
        "App.tsx": `import React from "react";\n\nexport default function App() {\n  return <main className="p-10 text-2xl font-semibold">{${JSON.stringify(title)}}</main>;\n}\n`,
      };
    case "3d":
      return ARTIFACT_TEMPLATES.find((t) => t.kind === "3d")!.files;
  }
}

export const ARTIFACT_TEMPLATES: ArtifactTemplate[] = [
  {
    kind: "markdown",
    label: "Document",
    ext: ".md",
    title: "Architecture RFC",
    files: {
      "index.md": `# Architecture RFC

Write specifications, design docs, and notes collaboratively with AI agents.

## Capabilities

- **Render Toggle:** Switch effortlessly between **Rendered**, **Split**, and **Raw** Markdown.
- **Threaded Comments:** Toggle **Annotate** to highlight any passage and discuss changes without altering the doc.
- **KaTeX & Tables:** Inline math $E = mc^2$ and block formulas render natively.

| Layer | Runtime | Isolation |
| :--- | :--- | :--- |
| Server | Bun + Hono + SQLite WAL | Owner auth in production |
| Sandbox | \`srcdoc\` iframe | Opaque \`null\` origin |
| Live Collab | Yjs CRDT + WebSocket | Zero-ceremony MCP sync |

$$
T_{\\text{bundle}} \\le 45\\text{ms} \\quad (\\text{cached} < 1\\text{ms})
$$
`,
    },
  },
  {
    kind: "react",
    label: "React app",
    ext: ".tsx",
    title: "Interactive Calculator",
    files: {
      "App.tsx": `import React, { useEffect, useState } from "react";

export default function App() {
  const [turns, setTurns] = useState(2400);
  const [cacheRatio, setCacheRatio] = useState(68);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    window.atelier?.storage.get("budget").then((v: any) => {
      if (v?.turns) setTurns(v.turns);
      if (v?.cacheRatio) setCacheRatio(v.cacheRatio);
    }).catch(() => {});
  }, []);

  const persist = async (nextTurns: number, nextCache: number) => {
    setTurns(nextTurns);
    setCacheRatio(nextCache);
    await window.atelier?.storage.set("budget", { turns: nextTurns, cacheRatio: nextCache }).catch(() => {});
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  };

  const uncached = 100 - cacheRatio;
  const monthly = Math.round((turns * 30 * (uncached * 0.004 + cacheRatio * 0.0004)) / 100);
  const latency = Math.round(620 - cacheRatio * 2.9);

  return (
    <div className="min-h-screen p-6 md:p-10 max-w-2xl mx-auto">
      <div className="flex items-baseline justify-between border-b border-neutral-200 dark:border-neutral-800 pb-4 mb-6">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-wider text-neutral-500">React 19 · Atelier KV</div>
          <h1 className="text-2xl font-semibold tracking-tight mt-1">Inference Budget Modeler</h1>
        </div>
        <span className="text-xs font-mono text-emerald-600">{saved ? "● Saved to KV" : "● Live"}</span>
      </div>

      <div className="grid grid-cols-3 border border-neutral-200 dark:border-neutral-800 mb-8">
        <div className="p-4 border-r border-neutral-200 dark:border-neutral-800">
          <div className="text-[10px] font-mono uppercase text-neutral-500">Monthly Spend</div>
          <div className="text-2xl font-mono font-semibold mt-1">\${monthly}</div>
        </div>
        <div className="p-4 border-r border-neutral-200 dark:border-neutral-800">
          <div className="text-[10px] font-mono uppercase text-neutral-500">P95 Latency</div>
          <div className="text-2xl font-mono font-semibold mt-1">{latency}ms</div>
        </div>
        <div className="p-4">
          <div className="text-[10px] font-mono uppercase text-neutral-500">Cache Hit</div>
          <div className="text-2xl font-mono font-semibold mt-1">{cacheRatio}%</div>
        </div>
      </div>

      <div className="space-y-6">
        <div>
          <div className="flex justify-between text-xs mb-2">
            <span>Daily Agent Turns</span>
            <strong className="font-mono">{turns.toLocaleString()}</strong>
          </div>
          <input
            type="range"
            min={500}
            max={10000}
            step={100}
            value={turns}
            onChange={(e) => persist(Number(e.target.value), cacheRatio)}
            className="w-full accent-black dark:accent-white"
          />
        </div>

        <div>
          <div className="flex justify-between text-xs mb-2">
            <span>Prompt Cache Ratio</span>
            <strong className="font-mono">{cacheRatio}%</strong>
          </div>
          <input
            type="range"
            min={10}
            max={95}
            step={1}
            value={cacheRatio}
            onChange={(e) => persist(turns, Number(e.target.value))}
            className="w-full accent-black dark:accent-white"
          />
        </div>
      </div>
    </div>
  );
}
`,
    },
  },
  {
    kind: "deck",
    label: "Presentation",
    ext: ".md slides",
    title: "Keynote Architecture Deck",
    files: {
      "slides.md": `# Navuln Atelier

A self-hosted interactive studio built for human + AI agent collaboration.

---

## Why Atelier?

- **Instant** for lightweight one-off shares
- **Powerful** for multi-file React apps, Keynote decks, and 3D scenes
- **Two-way loop** with pinned annotations, threaded replies, and live CRDT editing

---

## Architecture in Three Numbers

| Metric | Target |
| :--- | :--- |
| TSX compile | < 50ms |
| Sandbox origin | \`null\` (100% isolated) |
| Agent CRDT ceremony | Zero |
`,
    },
  },
  {
    kind: "mermaid",
    label: "Diagram",
    ext: ".mmd",
    title: "System Sync Flow",
    files: {
      "index.mmd": `flowchart LR
  Agent["T3 Code Agent (MCP)"] -->|"patch_artifact"| Room["Yjs Live Room"]
  Agent -.->|"read_feedback"| DB["SQLite WAL"]
  Room -->|"CRDT Delta"| Studio["Studio / Phone (/ws)"]
  Room -->|"Snapshot"| DB
  Studio -->|"Pinned Comment + Reply"| DB
`,
    },
  },
  {
    kind: "3d",
    label: "3D scene",
    ext: ".tsx",
    title: "Interactive 3D Assembly",
    files: {
      "Scene.tsx": `import React, { useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, Grid } from "@react-three/drei";

function Assembly() {
  const outer = useRef<any>(null);
  const inner = useRef<any>(null);

  useFrame((_, delta) => {
    if (outer.current) outer.current.rotation.y += delta * 0.28;
    if (inner.current) {
      inner.current.rotation.y -= delta * 0.55;
      inner.current.rotation.x += delta * 0.25;
    }
  });

  return (
    <group position={[0, 1.1, 0]}>
      <mesh ref={outer}>
        <boxGeometry args={[1.8, 1.8, 1.8]} />
        <meshStandardMaterial color="#111111" wireframe />
      </mesh>
      <mesh ref={inner}>
        <octahedronGeometry args={[0.72, 0]} />
        <meshStandardMaterial color="#16a34a" roughness={0.25} metalness={0.3} />
      </mesh>
    </group>
  );
}

export default function Scene() {
  return (
    <div style={{ width: "100%", height: "100vh", position: "relative" }}>
      <Canvas camera={{ position: [3.6, 2.8, 3.6], fov: 38 }} gl={{ preserveDrawingBuffer: true }}>
        <ambientLight intensity={0.8} />
        <directionalLight position={[5, 8, 5]} intensity={1.2} />
        <Assembly />
        <Grid args={[12, 12]} cellColor="#d4d4d8" sectionColor="#a1a1aa" />
        <OrbitControls makeDefault enableDamping />
      </Canvas>
      <div style={{ position: "absolute", top: 14, left: 16, fontFamily: "ui-monospace,monospace", fontSize: 11, opacity: 0.7 }}>
        DRAG TO ORBIT · SCROLL TO ZOOM
      </div>
    </div>
  );
}
`,
    },
  },
  {
    kind: "svg",
    label: "SVG",
    ext: ".svg",
    title: "Architectural Schematic",
    files: {
      "index.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 280" width="480" height="280">
  <rect x="24" y="24" width="432" height="232" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.3"/>
  <path d="M240 52L332 98V182L240 228L148 182V98L240 52Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
  <path d="M240 52V144M240 144L332 98M240 144L148 98M240 144V228" stroke="currentColor" stroke-width="1.2" opacity="0.35"/>
  <path d="M240 94L286 117V161L240 184L194 161V117L240 94Z" fill="#16A34A" fill-opacity="0.18" stroke="#16A34A" stroke-width="2" stroke-linejoin="round"/>
</svg>
`,
    },
  },
  {
    kind: "html",
    label: "HTML page",
    ext: ".html",
    title: "Quick HTML Prototype",
    files: {
      "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; display: grid; place-items: center; min-height: 100vh; }
  .box { text-align: center; }
  button { margin-top: 12px; padding: 8px 16px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; font-weight: 600; }
</style>
</head>
<body>
  <div class="box">
    <h1>Navuln Atelier</h1>
    <p id="count">Clicks: 0</p>
    <button id="btn">Increment</button>
  </div>
  <script>
    let n = 0;
    document.getElementById("btn").onclick = () => {
      n++;
      document.getElementById("count").textContent = "Clicks: " + n;
    };
  </script>
</body>
</html>`,
    },
  },
];
