import { number, operation, string, type Args, type Spec } from "./operation-schema";
import { flushSync } from "react-dom";

// Scope references to mounted controls in this editor. The model never supplies
// a selector, event name, handler, approval boolean, URL or global coordinate.
const candidates = [
  "button", "input", "select", "textarea", "canvas", "summary", "[data-or-events]",
  "[role=button]", "[role=tab]", "[role=menuitem]", "[role=option]", "[role=switch]",
  "[role=slider]", "[role=combobox]", "[role=checkbox]", "[draggable=true]",
].join(",");
const restricted = ".dsh-review,[data-mcp-private],dialog,form[action],a[href],[inert],[hidden],[aria-hidden=true],input[type=password],input[type=url],input[type=hidden],input[type=file]";
const destructive = /delete|clear|remove|discard|replace|reset|overwrite|unlink|cut\b|删除|移除|清空|清除|覆盖|替换|放弃|重置|剪切|解除/i;
const position = { x: "number 0 1?", y: "number 0 1?" };
const modifiers = { shift:"boolean?", alt:"boolean?", meta:"boolean?" };

function visible(el: HTMLElement) {
  if (!el.isConnected || el.closest(restricted)) return false;
  if (!el.closest(".pi-draft-editor, [role=menu], [role=listbox], [role=dialog], [data-radix-popper-content-wrapper]")) return false;
  const style = getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none" && el.getClientRects().length !== 0;
}
function label(el: HTMLElement) {
  // The accessibility name of a text clip contains the entire cue. Keep
  // accessibility intact for users, but only describe its identity to chat.
  if (el.hasAttribute("data-or-text-id")) return "Text clip";
  const inner = el.matches("button,summary,[role=menuitem],[role=option],[role=tab]") ?
    Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join(" ") : "";
  const name = el.getAttribute("aria-label") || el.title || inner.trim() || el.getAttribute("placeholder") ||
    el.dataset.testid || el.dataset.orComponent || el.localName;
  return name.replace(/\s+/g," ").slice(0,96);
}
function describe(el: HTMLElement) {
  const input = el instanceof HTMLInputElement;
  const select = el instanceof HTMLSelectElement;
  const slider = el.getAttribute("role") === "slider";
  const owner = el.closest<HTMLElement>("[data-or-text-id],[data-or-clip-id]")?.dataset;
  return {
    clipId:owner?.orTextId ?? owner?.orClipId,
    label: label(el), role: el.getAttribute("role") || (input ? el.type : el.localName),
    component: el.dataset.orComponent, events: el.dataset.orEvents,
    disabled: el.matches(":disabled,[aria-disabled=true]") || !!el.closest("[aria-disabled=true]"),
    pressed: el.getAttribute("aria-pressed") ?? el.getAttribute("aria-selected") ?? el.getAttribute("aria-checked"),
    ...(input && ["range","number"].includes(el.type) && { min:el.min, max:el.max, step:el.step, value:el.value }),
    ...(input && ["checkbox","radio"].includes(el.type) && { checked:el.checked }),
    ...(slider && { value:el.getAttribute("aria-valuenow"), min:el.getAttribute("aria-valuemin"), max:el.getAttribute("aria-valuemax") }),
    ...(select && { value:el.value, options:Array.from(el.options).slice(0,100).map(o=>({ label:o.label.slice(0,80), value:o.value.slice(0,100), disabled:o.disabled })) }),
  };
}

function location(el: HTMLElement, params: Args) {
  const box = el.getBoundingClientRect();
  return { clientX:box.left + box.width * (number(params,"x") ?? 0.5),
    clientY:box.top + box.height * (number(params,"y") ?? 0.5),
    shiftKey:Boolean(params.shift), metaKey:Boolean(params.meta), altKey:Boolean(params.alt),
    bubbles:true, cancelable:true };
}

function update(el: HTMLElement, value: unknown) {
  if (el instanceof HTMLInputElement && ["checkbox","radio"].includes(el.type)) {
    if (typeof value !== "boolean") throw new Error("Expected a boolean.");
    if (value !== el.checked) el.click();
    return;
  }
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) {
    throw new Error("Choose a writable field. For sliders use Edit value or control.drag.");
  }
  if (el instanceof HTMLSelectElement) {
    if (!Array.from(el.options).some(o=>o.value === String(value) && !o.disabled)) throw new Error("Unknown or disabled option.");
  } else if (el.readOnly || (el.maxLength >= 0 && String(value).length > el.maxLength)) {
    throw new Error("This field cannot accept that value.");
  }
  if (el instanceof HTMLInputElement && ["number","range"].includes(el.type)) {
    const trial = el.cloneNode() as HTMLInputElement;
    trial.value = String(value);
    if (!trial.value || !trial.validity.valid || Number(trial.value) !== Number(value)) throw new Error("Value outside allowed range.");
  }
  // Use the native setter so React's input tracker can observe the change.
  el.focus();
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype :
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(el, String(value));
  el.dispatchEvent(new Event("input", { bubbles:true }));
  el.dispatchEvent(new Event("change", { bubbles:true }));
  el.blur();
}

export function createControls() {
  const handles = new Map<string, { element:HTMLElement; identity:string }>();
  function list(continuing = false) {
    if (!continuing) handles.clear();
    const refs = new Map([...handles.entries()].map(([ref, {element}]) => [element,ref]));
    return Array.from(document.querySelectorAll<HTMLElement>(candidates)).filter(visible).map(element => {
      const existing = refs.get(element);
      const ref = existing && handles.get(existing)?.identity === JSON.stringify(describe(element)) ? existing : crypto.randomUUID();
      handles.set(ref, { element, identity:JSON.stringify(describe(element)) });
      return { ref, ...describe(element) };
    });
  }
  function resolve(ref: string) {
    const stored = handles.get(ref);
    if (!stored || !visible(stored.element) || stored.identity !== JSON.stringify(describe(stored.element))) {
      throw new Error("Stale control. Inspect controls again.");
    }
    if (describe(stored.element).disabled) throw new Error("Control is disabled.");
    return stored.element;
  }
  function bind(spec: Spec, action: (el: HTMLElement, data: Args) => void) {
    return operation("control", { ref:"string", ...spec }, a => {
      const el = resolve(string(a,"ref"));
      if (destructive.test(label(el)) && !window.confirm("OpenReel · " + label(el) + "?")) throw new Error("User cancelled.");
      action(el, a);
      handles.clear();
    });
  }
  const operations = {
    "control.click": bind({ ...position, ...modifiers }, (el,a) => {
      const init = location(el,a);
      el.dispatchEvent(new PointerEvent("pointerdown",{...init, pointerType:"mouse", buttons:1}));
      el.dispatchEvent(new MouseEvent("mousedown",{...init, buttons:1}));
      el.dispatchEvent(new PointerEvent("pointerup",{...init, pointerType:"mouse"}));
      el.dispatchEvent(new MouseEvent("mouseup",init));
      el.dispatchEvent(new MouseEvent("click",{ ...init, detail:1 }));
    }),
    "control.doubleClick": bind(position, (el,a) => el.dispatchEvent(new MouseEvent("dblclick",{...location(el,a),detail:2}))),
    "control.context": bind(position, (el,a) => el.dispatchEvent(new MouseEvent("contextmenu",{...location(el,a),button:2}))),
    "control.hover": bind(position, (el,a) => {
      el.dispatchEvent(new MouseEvent("mouseover",location(el,a)));
      el.dispatchEvent(new MouseEvent("mousemove",location(el,a)));
    }),
    "control.change": bind({ value:"value" }, (el,a) => update(el,a.value)),
    "control.key": bind({ key:"Enter|Escape|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|Tab" }, (el,a) => {
      el.focus();
      el.dispatchEvent(new KeyboardEvent("keydown",{ key:string(a,"key"), bubbles:true }));
    }),
    "control.scroll": bind({ delta:"number -10000 10000", ...modifiers }, (el,a) => {
      const event = new WheelEvent("wheel",{ ...location(el,a), deltaY:number(a,"delta") });
      if (el.dispatchEvent(event)) el.scrollTop += event.deltaY;
    }),
    "control.drag": bind({ ...position, ...modifiers, targetRef:"string?", toX:"number 0 1", toY:"number 0 1" }, (el,a) => {
      const dest = a.targetRef ? resolve(string(a,"targetRef")) : el;
      if (dest !== el && destructive.test(label(dest)) && !window.confirm("OpenReel · " + label(dest) + "?")) throw new Error("User cancelled.");
      const from = location(el,a), to = location(dest,{ ...a, x:a.toX, y:a.toY });
      if (el.draggable && typeof DataTransfer !== "undefined") {
        const dataTransfer = new DataTransfer();
        el.dispatchEvent(new DragEvent("dragstart",{...from,dataTransfer}));
        dest.dispatchEvent(new DragEvent("dragover",{...to,dataTransfer}));
        dest.dispatchEvent(new DragEvent("drop",{...to,dataTransfer}));
        el.dispatchEvent(new DragEvent("dragend",{...to,dataTransfer}));
      } else {
        const pointer = (e:HTMLElement, phase:string, pt:typeof from, buttons:number) => {
          e.dispatchEvent(new PointerEvent("pointer"+phase,{...pt,buttons,pointerId:1,pointerType:"mouse",isPrimary:true}));
          e.dispatchEvent(new MouseEvent("mouse"+phase,{...pt,buttons}));
        };
        // Timeline handles attach window listeners in React effects after
        // pointerdown. Flush that render before moving the handle.
        flushSync(() => pointer(el,"down",from,1));
        flushSync(() => pointer(dest,"move",to,1));
        pointer(dest,"up",to,0);
      }
    }),
  };
  return { list, operations, reset: () => handles.clear() };
}
