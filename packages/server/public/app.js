// Everything from the server is put on the page with textContent, never as HTML.
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

// The token arrives after "#", which browsers never send to a server.
let token = new URLSearchParams(location.hash.slice(1)).get("token");
try {
  if (token) sessionStorage.setItem("waoss-token", token);
  else token = sessionStorage.getItem("waoss-token");
} catch {
  // Storage can be unavailable. The token then lasts until the page is reloaded.
}
if (location.hash) history.replaceState(null, "", location.pathname);

async function request(path, body) {
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) {
    throw new Error("This link has expired. Open the address that `waoss dashboard` printed.");
  }
  if (!response.ok) throw new Error((await response.json()).error);
  return response;
}

const api = async (path, body) => (await request(path, body)).json();

function show(message) {
  $("status").textContent = message;
  $("status").hidden = !message;
}

/** Runs an action and puts any failure where it can be read. */
function attempt(action) {
  return async (event) => {
    event?.preventDefault();
    show("");
    try {
      await action(event);
    } catch (error) {
      show(error.message === "Failed to fetch" ? "WAOSS is not running any more." : error.message);
    }
  };
}

function diffBlock(text) {
  const block = el("pre", { tabIndex: 0 });
  for (const line of text.split("\n")) {
    const kind = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "remove"
        : line.startsWith("@@")
          ? "hunk"
          : "";
    block.append(el("span", { className: kind, textContent: line }));
  }
  return block;
}

async function loadState() {
  const state = await api("state");
  $("project").textContent = state.project;
  const options = state.providers.map((name) => el("option", { value: name, textContent: name }));
  if (!state.providers.includes(state.provider)) {
    options.push(el("option", { value: state.provider, textContent: state.provider }));
  }
  $("provider").replaceChildren(...options);
  $("provider").value = state.provider;
  $("model").value = state.model ?? "";
}

$("model-form").addEventListener(
  "submit",
  attempt(async () => {
    const model = $("model").value.trim();
    await api("model", { provider: $("provider").value, ...(model && { model }) });
    await loadState();
    addNote(`Using ${$("provider").value} ${$("model").value}`);
  }),
);

// Chat

let reply = null;
const questions = new Map();

function add(node) {
  const nearEnd = innerHeight + scrollY >= document.body.scrollHeight - 160;
  $("log").querySelector(".empty")?.remove();
  $("log").append(node);
  reply = node.className === "reply" ? node : null;
  if (nearEnd) scrollTo(0, document.body.scrollHeight);
  return node;
}

const addNote = (text) => add(el("p", { className: "note", textContent: text }));

function askCard(event) {
  const keeping = event.permission === "review";
  const title = keeping ? "Keep these changes?" : `Allow ${event.tool}?`;
  const answer = (allow) =>
    attempt(async () => {
      for (const button of card.querySelectorAll("button")) button.disabled = true;
      await api(`approvals/${event.id}`, { allow });
    });
  const yes = el("button", { className: "primary", textContent: keeping ? "Keep" : "Allow" });
  const no = el("button", { textContent: keeping ? "Undo them" : "Deny" });
  yes.addEventListener("click", answer(true));
  no.addEventListener("click", answer(false));
  const card = el("div", { className: "ask" }, el("h2", { textContent: title }));
  if (!keeping) card.append(diffBlock(event.summary));
  card.append(el("div", { className: "actions" }, yes, no));
  questions.set(event.id, card);
  add(card);
  card.scrollIntoView({ block: "nearest" });
}

function handle(event) {
  if (event.type === "text") {
    if (!reply) add(el("div", { className: "reply" }));
    reply.textContent += event.text;
  } else if (event.type === "tool") {
    add(el("p", { className: "step", textContent: `${event.name} ${event.detail}`.trim() }));
  } else if (event.type === "note" || event.type === "error") {
    addNote(event.text ?? event.message);
  } else if (event.type === "approval") {
    askCard(event);
  } else if (event.type === "approval_closed") {
    const card = questions.get(event.id);
    if (!card) return;
    const heading = card.querySelector("h2");
    const word = card.querySelector("button.primary").textContent === "Keep" ? "Kept" : "Allowed";
    heading.textContent = `${heading.textContent.replace(/\?$/, "")}: ${event.allowed ? word : "refused"}`;
    card.classList.add("answered");
    card.querySelector(".actions").remove();
    questions.delete(event.id);
  } else if (event.type === "done") {
    const changed = event.changed.length ? ` Changed: ${event.changed.join(", ")}` : "";
    addNote(`Finished: ${event.status.replace("_", " ")}.${changed}`);
  }
}

function setBusy(busy) {
  $("send").disabled = busy;
  $("new").disabled = busy;
  $("stop").hidden = !busy;
}

async function run(mode, text) {
  setBusy(true);
  try {
    const response = await request("run", { mode, text });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) handle(JSON.parse(line));
    }
  } finally {
    setBusy(false);
  }
}

$("composer").addEventListener(
  "submit",
  attempt(async () => {
    const mode = $("mode").value;
    const text = $("task").value.trim();
    if ((mode !== "review" && !text) || $("send").disabled) return;
    add(
      el("p", { className: "said", textContent: mode === "review" ? "Review my changes" : text }),
    );
    $("task").value = "";
    try {
      await run(mode, text);
    } catch (error) {
      $("task").value = text;
      throw error;
    }
  }),
);

$("task").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) $("composer").requestSubmit();
});

$("stop").addEventListener(
  "click",
  attempt(() => api("stop", {})),
);

$("new").addEventListener(
  "click",
  attempt(async () => {
    await api("reset", {});
    $("log").replaceChildren(el("p", { className: "empty", textContent: "New conversation." }));
    reply = null;
  }),
);

// Changes

async function loadChanges() {
  const sets = await api("changes");
  const items = sets.map((set) => {
    const when = new Date(set.startedAt).toLocaleString();
    const view = el("button", { textContent: "Show diff" });
    const undo = el("button", {
      textContent: set.undone ? "Undone" : "Undo",
      disabled: set.undone,
    });
    const detail = el("div");
    view.addEventListener(
      "click",
      attempt(async () => {
        if (detail.hasChildNodes()) return detail.replaceChildren();
        for (const file of await api(`diff?id=${encodeURIComponent(set.id)}`)) {
          detail.append(el("h2", { textContent: file.path }), diffBlock(file.diff));
        }
      }),
    );
    let force = false;
    undo.addEventListener(
      "click",
      attempt(async () => {
        const report = await api("undo", { id: set.id, force });
        const problems = [
          ...report.conflicts.map((path) => `${path} changed since, so it was kept.`),
          ...report.failed.map((failure) => `${failure.path}: ${failure.reason}`),
        ];
        if (problems.length === 0) return loadChanges();
        force = report.conflicts.length > 0;
        if (force) undo.textContent = "Undo anyway, losing later edits";
        show(problems.join(" "));
      }),
    );
    return el(
      "li",
      {},
      el("strong", { textContent: set.label }),
      el("small", { textContent: `${when}, ${set.files.join(", ")}` }),
      el("div", { className: "actions" }, view, undo),
      detail,
    );
  });
  $("changes").replaceChildren(
    ...(items.length
      ? items
      : [el("li", { textContent: "WAOSS has not changed any files here." })]),
  );
}

// Files

let files = [];

function listFiles() {
  const wanted = $("filter").value.toLowerCase();
  const matches = files.filter((file) => file.toLowerCase().includes(wanted)).slice(0, 500);
  $("files").replaceChildren(
    ...matches.map((path) => {
      const button = el("button", { type: "button", textContent: path });
      button.addEventListener(
        "click",
        attempt(async () => {
          for (const other of $("files").querySelectorAll("[aria-current]")) {
            other.removeAttribute("aria-current");
          }
          button.setAttribute("aria-current", "true");
          const file = await api(`file?path=${encodeURIComponent(path)}`);
          $("file").textContent = file.content + (file.truncated ? "\n[cut]" : "");
          $("file").scrollTo(0, 0);
        }),
      );
      return el("li", {}, button);
    }),
  );
}

$("filter").addEventListener("input", listFiles);

// Memory

async function loadMemory() {
  const memory = await api("memory");
  const notes = memory.notes.map((note) => {
    const forget = el("button", { textContent: "Forget" });
    forget.addEventListener(
      "click",
      attempt(async () => {
        await api("forget", { id: note.id });
        await loadMemory();
      }),
    );
    return el("li", {}, el("p", { textContent: note.text }), forget);
  });
  const tasks = memory.tasks
    .slice()
    .reverse()
    .map((task) =>
      el(
        "li",
        {},
        el("span", { textContent: task.task }),
        el("small", { textContent: `${new Date(task.at).toLocaleString()}, ${task.status}` }),
      ),
    );
  $("notes").replaceChildren(
    ...(notes.length ? notes : [el("li", { textContent: "Nothing remembered yet." })]),
  );
  $("tasks").replaceChildren(
    ...(tasks.length ? tasks : [el("li", { textContent: "No tasks yet." })]),
  );
}

$("memory-form").addEventListener(
  "submit",
  attempt(async () => {
    const text = $("note").value.trim();
    if (!text) return;
    await api("memory", { text });
    $("note").value = "";
    await loadMemory();
  }),
);

// Sections

const loaders = {
  changes: loadChanges,
  files: async () => {
    files = await api("files");
    listFiles();
  },
  memory: loadMemory,
};

for (const tab of document.querySelectorAll("nav button")) {
  tab.addEventListener(
    "click",
    attempt(async () => {
      for (const other of document.querySelectorAll("nav button")) {
        other.removeAttribute("aria-current");
        $(`view-${other.dataset.view}`).hidden = other !== tab;
      }
      tab.setAttribute("aria-current", "page");
      await loaders[tab.dataset.view]?.();
    }),
  );
}

attempt(loadState)();
