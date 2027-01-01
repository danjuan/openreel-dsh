import ts from "typescript";
import { basename } from "node:path";

const physical = new Map([
  ["onClick", "click"], ["onDoubleClick", "doubleClick"], ["onContextMenu", "context"],
  ["onKeyDown", "key"], ["onKeyUp", "key"], ["onKeyPress", "key"],
  ["onWheel", "scroll"], ["onScroll", "scroll"], ["onDrop", "drag"],
  ["onInput", "change"], ["onChange", "change"], ["onBlur", "change"], ["onFocus", "change"],
  ["onSelect", "click"], ["onSubmit", "key"],
]);
function route(key) {
  const event = key.replace(/Capture$/, "");
  if (/^on(Drag|Touch|MouseDown|MouseUp|PointerDown|PointerUp)/.test(event)) return "drag";
  if (/^on(Mouse|Pointer)/.test(event)) return "hover";
  return physical.get(event);
}

// Private MCP dialogs are intentionally inaccessible to generic control.*.
// Named operations can initiate a review but cannot supply protected inputs.
function mcpTarget(testId, tag) {
  switch (testId) {
    case '"mcp-open"': case '"mcp-close"': case '"mcp-list"': case '"mcp-exit"':
    case '"mcp-add"': case '"mcp-edit"': case '"mcp-enable"': case '"mcp-refresh"':
    case '"mcp-remove"': case '"mcp-permission"': case '"mcp-test"': case '"mcp-cancel"':
      return testId.slice(1,-1).replace("mcp-", "mcp.");
    case '"mcp-confirm"': return "mcp.test,mcp.enable,mcp.refresh,mcp.remove,mcp.permission,mcp.add,mcp.edit + user";
    case '"mcp-approve"': case '"mcp-reject"': return "MCP call + user";
    case '"mcp-dialog"': case '{form ? "mcp-cancel" : "mcp-close"}': return "mcp.cancel,mcp.close + user";
    case '"mcp-success"': return "mcp.list";
    case '"mcp-probe"': case '"mcp-save"': case '"mcp-name"': case '"mcp-url"':
    case '"mcp-command"': case '"mcp-args"': case '"mcp-transport"': case '"mcp-secret-key"':
    case '"mcp-credential"': case '"mcp-clear-secret"': return "mcp.add,mcp.edit + user";
  }
  if (tag === "form") return "mcp.add,mcp.edit + user";
  if (tag === "p" || tag === "span") return "mcp.list";
  return "unmapped MCP control";
}

// Use the same parser as the inventory. Add references to native event surfaces
// (e.g. canvas handles and div scrubbing areas), never invoke a React private API.
export function controlsIn(file, source, annotate = false) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const component = basename(file).replace(/\.[jt]sx?$/, "").replace(/[^\w-]/g, "");
  const rows = [], additions = [];
  const text = node => node?.getText(tree).replace(/\s+/g, " ").trim() ?? "";
  const put = (name, target, code) => rows.push({ name, target, code });
  function walk(n) {
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) {
      const tag = text(n.tagName);
      const attrs = new Map(n.attributes.properties.filter(ts.isJsxAttribute).map(a => [text(a.name), a]));
      const events = [...attrs.keys()].filter(k => /^on[A-Z]/.test(k));
      const native = /^[a-z][\w-]*$/.test(tag);
      const kinds = new Set(events.map(route).filter(Boolean));
      const standard = /^(input|textarea|button|select|summary|canvas)$/.test(tag);
      const semantic = attrs.has("draggable") || attrs.has("role") || attrs.has("contentEditable");
      if (tag === "input" || tag === "textarea" || tag === "select") kinds.add("change");
      if (tag === "button" || tag === "summary" || attrs.has("role")) kinds.add("click");
      if (tag === "canvas" || attrs.has("draggable")) kinds.add("drag");
      if (native && annotate && kinds.size) {
        additions.push([n.tagName.end, ' data-or-component="' + component + '" data-or-events="' + [...kinds].join(" ") + '"']);
      }
      const section = ts.isStringLiteral(attrs.get("sectionId")?.initializer ?? n);
      if (events.length || standard || semantic || section || /(?:Button|Slider|MenuItem|Switch|Input)$/.test(tag)) {
        const labels = ["sectionId", "aria-label", "title", "name", "id", "placeholder", "role", "type", "label"];
        if (component === "McpPanel") labels.unshift("data-testid");
        const label = labels.map(k => text(attrs.get(k)?.initializer)).find(Boolean) ||
          (ts.isJsxElement(n.parent) && text(n.parent.children.find(ts.isJsxText))) || "";
        const desc = [tag, label.slice(0, 65), events.join("+")].filter(Boolean).join(" ");
        const target = component === "McpPanel" ? mcpTarget(text(attrs.get("data-testid")?.initializer),tag) :
          component === "RippleTrimDialog" || tag === "RippleTrimDialog" ? "clip.rippleTrim" :
          section ? "workspace.section" :
          file.endsWith("/dsh/CloudCaptions.tsx") ? "caption_start/job + user" :
          file.endsWith("/dsh/main.tsx") && /captionProgress|dsh-caption-progress/.test(text(n)) ? "caption_start/job" :
          file.endsWith("/dsh/main.tsx") ? "draft.recovery + user" :
          text(attrs.get("type")?.initializer) === '"file"' ? "input + user" :
          native && kinds.size ? [...kinds].map(k => "control." + k).join(",") : "controls via component";
        // Include callback bodies, value ranges, object-dependent conditions,
        // disabled flags and all props, without copying handlers into the model.
        put(desc, target, text(n));
      }
    } else if (ts.isArrayLiteralExpression(n) && n.elements.length === 2 &&
        ts.isStringLiteral(n.elements[0]) && file.endsWith("/useKeyboardShortcuts.ts")) {
      put(n.elements[0].text, "shortcut", text(n));
    } else if (ts.isPropertyAssignment(n) && /^on[A-Z]/.test(text(n.name))) {
      const ripple = (component === "ClipContextMenu" && text(n.initializer) === "onRippleTrim") ||
        (component === "ClipComponent" && text(n.name) === "onRippleTrim");
      put(text(n.name), ripple ? "clip.rippleTrim" : "controls via component", text(n));
    } else if (ts.isCallExpression(n) && text(n.expression).endsWith(".addEventListener") &&
        ts.isStringLiteral(n.arguments[0] ?? n) && /^(mouse|drag|pointer|click|dblclick|contextmenu|key|drop|wheel|touch|input|change)/.test(n.arguments[0].text)) {
      put(text(n.expression) + " " + n.arguments[0].text, "controls via component", text(n));
    }
    ts.forEachChild(n, walk);
  }
  walk(tree);
  for (const [index, attributes] of additions.reverse()) source = source.slice(0,index) + attributes + source.slice(index);
  return { source, rows };
}

export function agentControlsPlugin() {
  return {
    name: "openreel-agent-controls",
    enforce: "pre",
    transform(source, id) {
      if (!/\/(apps\/web|packages\/ui)\/src\/.*\.[jt]sx$/.test(id) || id.includes("/src/dsh/")) return;
      const output = controlsIn(id, source, true).source;
      if (source !== output) return { code: output, map: null };
    },
  };
}
