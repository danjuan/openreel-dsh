import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Cable, ChevronLeft, Plus, RefreshCw, X } from "lucide-react";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import type { McpConfig, McpController, McpService, Permission } from "./mcp";
import "./mcp.css";

const label = (cn: string, en: string) => zh() ? cn : en;
const rights = {
  ask: ["每次确认", "Ask every time"],
  auto: ["自动调用", "Allow automatically"],
  deny: ["禁止调用", "Block"],
} as const;
const status = {
  disabled: ["已停用", "Disabled"], idle: ["待连接", "Idle"],
  ready: ["连接正常", "Connection verified"], error: ["连接失败", "Failed"],
} as const;
const permissionLabel = (value: Permission) => rights[value][zh() ? 0 : 1];
const handled = (action: Promise<void>) => { void action.catch(() => { /* controller reports sanitized failures */ }); };
type Props = { mcp: McpController };
type Snapshot = ReturnType<McpController["getState"]>;

function Service({ mcp, service }: Props & { service: McpService }) {
  const { id: serviceId, name, type, enabled, tools } = service;
  return <article className="mcp-service" data-testid="mcp-service" data-enabled={enabled} data-status={service.status}>
    <div className="mcp-line">
      <h3>{name}</h3>
      <span className="mcp-status">{status[service.status][zh() ? 0 : 1]}</span>
    </div>
    <p>{type === "stdio" ? "stdio" : "HTTP"} · {tools.length} {label("个工具", "tools")}</p>
    <div className="mcp-actions">
      <button data-testid="mcp-enable" onClick={() => mcp.propose({ op:"enable", serviceId, enabled:!enabled })}>
        {enabled ? label("停用", "Disable") : label("启用", "Enable")}
      </button>
      <button data-testid="mcp-edit" onClick={() => mcp.edit(serviceId)}>{label("编辑", "Edit")}</button>
      <button data-testid="mcp-test" onClick={() => mcp.propose({ op:"test", serviceId })}>
        {label("测试连接", "Test connection")}
      </button>
      <button data-testid="mcp-refresh" onClick={() => mcp.propose({ op:"refresh", serviceId })}>
        {label("刷新工具", "Refresh tools")}
      </button>
      <button className="mcp-remove" data-testid="mcp-remove" onClick={() => mcp.propose({ op:"remove", serviceId })}>
        {label("删除", "Delete")}
      </button>
    </div>
    {tools.map(tool => <div key={tool.name} data-tool={tool.name} className="mcp-tool" data-testid="mcp-tool">
      <div className="mcp-line">
        <strong>{tool.name}</strong>
        <select data-testid="mcp-permission" aria-label={label("工具权限", "Tool permission") + " · " + tool.name}
          value={tool.permission} onChange={e => mcp.propose({ op:"permission", serviceId, tool:tool.name,
            permission:e.target.value as Permission })}>
          {(["ask","auto","deny"] as const).map(p => <option key={p} value={p}>{permissionLabel(p)}</option>)}
        </select>
      </div>
      {tool.description && <p>{tool.description}</p>}
    </div>)}
  </article>;
}

function ServiceForm({ mcp, service }: Props & { service?: McpService }) {
  const [type, setType] = useState<McpConfig["type"]>(service?.type ?? "streamable-http");
  const [clear, setClear] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  // Keep credentials in this isolated form. They never become draft data or
  // inspector values. Empty means unchanged unless explicitly cleared.
  function submit(op: "save" | "test") {
    if (!form.current?.reportValidity()) return;
    const fields = new FormData(form.current);
    const value = (key: string) => String(fields.get(key) ?? "");
    const secret = value("secret");
    const config: McpConfig = {
      type, name: value("name").trim(),
      ...(service && { id: service.id }),
      ...(clear ? { secret:"" } : secret && { secret }),
    };
    const secretKey = value("secretKey").trim();
    if (secretKey) config.secretKey = secretKey;
    if (type === "stdio") {
      config.command = value("command").trim();
      try {
        const args = JSON.parse(value("args").trim() || "[]");
        if (!Array.isArray(args) || args.some(arg => typeof arg !== "string")) throw new Error();
        config.args = args;
      } catch {
        setError(label("请用 JSON 字符串数组填写参数。", "Enter arguments as a JSON array of strings."));
        return;
      }
    } else config.url = value("url").trim();
    setError("");
    handled(mcp.configure(op, config));
  }
  return <form ref={form} className="mcp-form" autoComplete="off"
    onInvalid={event => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement) || !zh()) return;
      if (field.name === "name") field.setCustomValidity("请填写服务名称。");
      if (field.name === "command") field.setCustomValidity("请填写启动命令。");
      if (field.name === "url") field.setCustomValidity("请填写有效的服务地址。");
    }}
    onInput={event => {
      if (event.target instanceof HTMLInputElement) event.target.setCustomValidity("");
      mcp.ownerInput();
    }}
    onSubmit={e => { e.preventDefault(); if (e.nativeEvent.isTrusted) submit("save"); }}>
    <h3>{service ? label("编辑服务", "Edit service") : label("添加 MCP 服务", "Add MCP service")}</h3>
    <label>{label("服务名称", "Service name")}
      <input data-testid="mcp-name" name="name" required maxLength={80} defaultValue={service?.name} />
    </label>
    <label>{label("连接方式", "Transport")}
      <select data-testid="mcp-transport" value={type} onChange={e => { setType(e.target.value as McpConfig["type"]); setError(""); }}>
        <option value="streamable-http">{label("流式 HTTP", "Streamable HTTP")}</option>
        <option value="stdio">{label("本地进程", "Local process")} · stdio</option>
      </select>
    </label>
    {type === "stdio" ? <>
      <label>{label("启动命令", "Command")}
        <input name="command" data-testid="mcp-command" required defaultValue={service?.command} />
      </label>
      <label>{label("参数（JSON 字符串数组）", "Arguments (JSON string array)")}
        <textarea name="args" data-testid="mcp-args" rows={2} defaultValue={JSON.stringify(service?.args ?? [])} />
      </label>
      <p>{label("只运行信任的本地程序。测试连接也会启动该程序。请勿在参数中填写密钥。", "Only run trusted programs. Testing starts the program. Keep secrets out of arguments.")}</p>
    </> : <label>{label("服务地址", "Server URL")}
      <input name="url" type="url" data-testid="mcp-url" required placeholder="https://…/mcp" defaultValue={service?.url} />
    </label>}
    <label>{type === "stdio" ? label("密钥环境变量名", "Secret environment variable") : label("认证请求头名称", "Authentication header")}
      <input name="secretKey" key={type} data-testid="mcp-secret-key" disabled={clear}
        defaultValue={service?.type === type && service.secretKey || (type === "stdio" ? "" : "Authorization")} />
    </label>
    <label>{label("密钥", "Secret")}
      <input type="password" autoComplete="new-password" name="secret" data-testid="mcp-credential" disabled={clear}
        placeholder={service?.hasSecret ? label("留空保留原密钥", "Blank keeps existing secret") :
          type === "stdio" ? label("可选", "Optional") : "Bearer …"} />
    </label>
    {service?.hasSecret && <label className="mcp-check">
      <input type="checkbox" data-testid="mcp-clear-secret" checked={clear} onChange={e => setClear(e.target.checked)} />
      {label("清除已保存的密钥", "Clear saved secret")}
    </label>}
    {error && <p role="alert">{error}</p>}
    <div className="mcp-actions">
      <button data-testid="mcp-probe" type="button" onClick={e => { if (e.isTrusted) submit("test"); }}>
        {label("测试连接", "Test connection")}
      </button>
      <button data-testid="mcp-save" type="submit" className="mcp-primary"
        onClick={e => { if (!e.isTrusted) e.preventDefault(); }}>{label("保存", "Save")}</button>
    </div>
  </form>;
}

function Confirm({ mcp, state }: Props & { state: Snapshot }) {
  const change = state.confirm!;
  const config = "config" in change ? change.config : state.host!.services.find(s => s.id === change.serviceId);
  const action = change.op === "enable" ? (change.enabled ? label("启用", "Enable") : label("停用", "Disable")) :
    change.op === "permission" ? label("修改工具权限", "Change tool permission") :
    change.op === "remove" ? label("删除", "Delete") :
    change.op === "refresh" ? label("刷新工具", "Refresh tools") :
    change.op === "test" ? label("测试连接", "Test connection") : label("保存", "Save");
  return <>
    <h3>{action} · {config?.name}</h3>
    {change.op === "permission" && <p>{change.tool} → {permissionLabel(change.permission)}</p>}
    {config?.type === "stdio" && (change.op === "save" || change.op === "test" || change.op === "refresh" ||
      change.op === "enable" && change.enabled) && <>
      <p>{label("请核对本地程序与参数，仅允许可信程序在本机运行。", "Check this command and its arguments. Only allow trusted programs.")}</p>
      <pre>{JSON.stringify([config.command, ...config.args ?? []], null, 2)}</pre>
    </>}
    <div className="mcp-actions">
      <button data-testid="mcp-cancel" onClick={() => mcp.cancel()}>{label("取消", "Cancel")}</button>
      <button className={change.op === "remove" ? "mcp-danger" : "mcp-primary"} data-testid="mcp-confirm"
        disabled={!config} onClick={e => { if (e.isTrusted) handled(mcp.confirm(change)); }}>{label("确认", "Confirm")}</button>
    </div>
  </>;
}

function Dialog({ mcp, state }: Props & { state: Snapshot }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { host, form, confirm, pending, success, error } = state;
  const review = host?.approval;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  function dismiss() {
    if (review) {
      if (!pending) handled(mcp.review(review.id, false));
    } else if (pending || confirm || form) mcp.cancel();
    else mcp.close();
  }
  return <dialog ref={ref} className="mcp-dialog" role="dialog" data-testid="mcp-dialog" data-mcp-private=""
    aria-labelledby="mcp-heading" onCancel={e => { e.preventDefault(); dismiss(); }}>
    <div className="mcp-line">
      <h2 id="mcp-heading">{review ? label("剪辑专家请求调用工具", "Editing expert requests a tool") : label("MCP 管理", "MCP services")}</h2>
      {!review && !confirm && !pending && <button data-testid={form ? "mcp-cancel" : "mcp-close"} onClick={dismiss}
        aria-label={form ? label("取消", "Cancel") : label("关闭", "Close")}>
        {form ? <ChevronLeft size={16} /> : <X size={16} />}
      </button>}
    </div>
    {!review && <p>{label("所有工作区的剪辑专家共用这些设置，普通对话不可用。", "These settings apply to the editing expert across workspaces. Regular chats do not have access.")}</p>}
    {error && <p role="alert">{error === "changed" ? label("配置已在其他窗口更新，请重新检查。", "Settings changed in another window. Check again.") :
      error === "secret" ? label("连接目标已变化，请重新输入或清除原密钥。", "The target changed. Re-enter or clear the saved secret.") :
      error === "config" ? label("请检查服务名称和参数。密钥请单独填写。", "Check the service name and settings. Enter the secret separately.") :
      error === "cancelled" ? label("操作已取消，请刷新状态。", "Cancelled. Refresh the status.") :
        label("操作失败。请检查连接、权限和设置后重试。", "Request failed. Check connection, permissions and settings, then retry.")}</p>}
    {!review && success && <p role="status" data-testid="mcp-success">{success === "test" ?
      label("连接成功", "Connection successful") : success === "state" ? label("状态已更新", "Status updated") :
        label("操作已完成", "Done")}</p>}
    {pending && <div className="mcp-line">
      <span role="status">{label("正在处理…", "Working…")}</span>
      {pending !== "review" && <button data-testid="mcp-cancel" onClick={dismiss}>{label("取消", "Cancel")}</button>}
    </div>}
    {form && <fieldset disabled={!!pending || !!confirm || !!review} hidden={!!confirm || !!review}>
      <ServiceForm mcp={mcp} service={form.service} />
    </fieldset>}
    {!pending && (review ? <section key={review.id}>
      <h3>{review.service} · {review.tool}</h3>
      <p>{label("本次仅发送以下参数。请核对内容与可能发生的费用。", "Review these arguments and any potential costs before sending.")}</p>
      <pre>{JSON.stringify(review.args, null, 2)}</pre>
      <div className="mcp-actions">
        <button data-testid="mcp-reject" onClick={dismiss}>{label("拒绝", "Reject")}</button>
        <button className="mcp-primary" data-testid="mcp-approve" onClick={e => {
          if (e.isTrusted) handled(mcp.review(review.id, true));
        }}>{label("仅允许本次", "Allow once")}</button>
      </div>
    </section> : confirm ? <Confirm mcp={mcp} state={state} /> : !form && <>
      <div className="mcp-actions">
        <button className="mcp-primary" data-testid="mcp-add" disabled={!host?.available} onClick={() => mcp.edit()}>
          <Plus size={14} />{label("添加服务", "Add service")}
        </button>
        <button data-testid="mcp-list" onClick={() => handled(mcp.list())}><RefreshCw size={13} />{label("刷新状态", "Refresh status")}</button>
      </div>
      {!host?.available ? <p role="alert">{label("当前环境无法启用专用 MCP。基础剪辑仍然可用。", "Private MCP unavailable. You can still edit.")}</p> :
        host.services.length === 0 ? <p>{label("还没有服务。可添加 HTTP 或本地 stdio 服务。", "No services yet. Add an HTTP or local stdio service.")}</p> :
          host.services.map(service => <Service key={service.id} service={service} mcp={mcp} />)}
    </>)}
  </dialog>;
}

export function McpPanel({ mcp }: Props) {
  const state = useSyncExternalStore(mcp.subscribe, mcp.getState);
  if (!state.host) return null;
  const active = mcp.active();
  const title = label("扩展服务", "Extensions");
  const exit = label("退出剪辑专家", "Exit editing expert");
  return <>
    <div className="mcp-tools" data-mcp-private="">
      <button type="button" className="dsh-action" data-testid="mcp-open" data-mcp-active={active}
        aria-label={title} aria-haspopup="dialog" title={title} onClick={() => mcp.open()}>
        <Cable size={15} aria-hidden />
        <span>{title}</span>
      </button>
      {active && <button type="button" data-testid="mcp-exit" aria-label={exit} title={exit} onClick={() => handled(mcp.exit())}>
        <span>{label("剪辑专家", "Editing expert")}</span><X size={13} aria-hidden />
      </button>}
    </div>
    {(state.open || state.host.approval) && createPortal(<Dialog mcp={mcp} state={state} />, document.body)}
  </>;
}
