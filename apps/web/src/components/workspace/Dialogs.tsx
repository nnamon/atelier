import React, { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { getOrCreateSessionActor } from "../../lib/actor.js";
import { api } from "../../lib/api.js";
import { errorMessage, MOD } from "../../lib/format.js";
import { IMPORT_ACCEPT, importFiles } from "../../lib/importFiles.js";
import { navigate, studioPath } from "../../lib/nav.js";
import { ARTIFACT_TEMPLATES, blankFiles } from "../../lib/templates.js";
import { useWorkspace } from "../../lib/workspace.js";
import { Dialog, Kbd } from "../ui.js";

export const NewArtifactDialog: React.FC<{ project?: string; onClose: () => void }> = ({
  project: initialProject,
  onClose,
}) => {
  const { projects, refresh } = useWorkspace();
  const [template, setTemplate] = useState(ARTIFACT_TEMPLATES[0]!);
  const [title, setTitle] = useState("");
  const [example, setExample] = useState(false);
  const [project, setProject] = useState(
    () => projects.find((p) => p.slug === initialProject)?.name ?? initialProject ?? ""
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const name = title.trim() || (example ? template.title : "Untitled");
    try {
      const { artifact } = await api.createArtifact({
        title: name,
        kind: template.kind,
        files: example ? template.files : blankFiles(template.kind, name),
        project: project.trim() || undefined,
        authorType: "human",
        authorLabel: getOrCreateSessionActor().label,
      });
      onClose();
      navigate(studioPath(artifact.slug));
      void refresh();
    } catch (err) {
      setError(errorMessage(err, "Could not create the artifact"));
      setBusy(false);
    }
  };

  const handleImport = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const created = await importFiles([...files], project.trim() || undefined);
    setBusy(false);
    if (created.length === 0) return;
    onClose();
    if (created.length === 1) navigate(studioPath(created[0]!));
    void refresh();
  };

  return (
    <Dialog label="New artifact" title="New artifact" onClose={onClose} className="sm:max-w-lg">
      <form onSubmit={create} className="px-5 pb-5 pt-2 flex flex-col gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="sp-label">Title</span>
          <input
            data-autofocus
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={example ? template.title : "Untitled"}
            className="sp-input"
          />
        </label>

        <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {ARTIFACT_TEMPLATES.map((t) => (
            <button
              key={t.kind}
              type="button"
              role="radio"
              aria-checked={t === template}
              onClick={() => setTemplate(t)}
              className={`text-left px-2.5 py-2 border rounded-[2px] cursor-pointer flex flex-col gap-0.5 ${
                t === template
                  ? "border-[var(--fg)] bg-[var(--bg-subtle)]"
                  : "border-[var(--border)] hover:border-[var(--fg-muted)]"
              }`}
            >
              <span className="text-[12.5px] font-semibold">{t.label}</span>
              <span className="mono text-[11px] text-[var(--fg-muted)]">{t.ext}</span>
            </button>
          ))}
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="sp-label">Project</span>
          <input
            value={project}
            onChange={(e) => setProject(e.target.value)}
            list="atelier-projects"
            maxLength={120}
            placeholder="None. Pick one or type a new name"
            className="sp-input"
          />
        </label>
        <datalist id="atelier-projects">
          {projects.map((p) => (
            <option key={p.id} value={p.name} />
          ))}
        </datalist>

        <label className="flex items-center gap-2 text-[12.5px] cursor-pointer w-fit">
          <input
            type="checkbox"
            checked={example}
            onChange={(e) => setExample(e.target.checked)}
            className="accent-[var(--fg)]"
          />
          Start from an example
        </label>

        {error && (
          <div role="alert" className="text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current!.click()}
            className="sp-btn sp-btn-ghost sp-btn-lg"
          >
            <Upload size={13} />
            Import files
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            className="hidden"
            onClick={(e) => (e.currentTarget.value = "")}
            onChange={(e) => void handleImport(e.target.files)}
          />
          <button type="submit" disabled={busy} className="sp-btn sp-btn-solid sp-btn-lg">
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </Dialog>
  );
};

export const NewProjectDialog: React.FC<{ onCreated: (slug: string) => void; onClose: () => void }> = ({
  onCreated,
  onClose,
}) => {
  const { refresh } = useWorkspace();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { project } = await api.createProject({ name: name.trim(), description: description.trim() || undefined });
      await refresh();
      onClose();
      onCreated(project.slug);
    } catch (err) {
      setError(errorMessage(err, "Could not create the project"));
      setBusy(false);
    }
  };

  return (
    <Dialog label="New project" title="New project" onClose={onClose}>
      <form onSubmit={create} className="px-5 pb-5 pt-2 flex flex-col gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="sp-label">Name</span>
          <input
            data-autofocus
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sp-input"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="sp-label">Description (optional)</span>
          <textarea
            rows={2}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Agents read this too, so say what the project is for."
            className="sp-textarea"
          />
        </label>
        {error && (
          <div role="alert" className="text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}
        <div className="flex justify-end">
          <button type="submit" disabled={busy || !name.trim()} className="sp-btn sp-btn-solid sp-btn-lg">
            Create project
          </button>
        </div>
      </form>
    </Dialog>
  );
};

const SHORTCUTS: Array<[string, Array<[string, string]>]> = [
  [
    "Anywhere",
    [
      [`${MOD}K`, "Search and commands"],
      ["N", "New artifact"],
      ["?", "This list"],
      ["Esc", "Close or cancel"],
    ],
  ],
  [
    "Artifact",
    [
      ["E", "Edit or read a document"],
      ["C", "Switch to code and back"],
      ["A", "Annotate"],
      ["R", "Comments and history panel"],
      [`${MOD}S`, "Save a version"],
      [`${MOD}P`, "Print or save as PDF"],
    ],
  ],
  [
    "Writing",
    [
      [`${MOD}Z`, "Undo what you changed"],
      [`${MOD}F`, "Find and replace"],
      [`${MOD}B`, "Bold"],
      [`${MOD}I`, "Italic"],
      ["Tab", "Indent a list item or code (Shift: back)"],
      ["Esc, Tab", "Leave the text"],
    ],
  ],
  [
    "Slides",
    [
      ["← →", "Previous or next slide"],
      ["G", "Slide overview"],
      ["F", "Full screen"],
    ],
  ],
];

export const ShortcutsDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <Dialog label="Keyboard shortcuts" title="Keyboard shortcuts" onClose={onClose}>
    <div className="px-5 pb-5 pt-2 flex flex-col gap-4">
      {SHORTCUTS.map(([section, rows]) => (
        <section key={section}>
          <h3 className="sp-label m-0 mb-1.5">{section}</h3>
          {rows.map(([keys, what]) => (
            <div key={keys} className="flex items-center justify-between py-1.5 text-[13px]">
              <span>{what}</span>
              <Kbd>{keys}</Kbd>
            </div>
          ))}
        </section>
      ))}
    </div>
  </Dialog>
);
