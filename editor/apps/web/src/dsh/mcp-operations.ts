import type { McpController, Permission } from "./mcp";
import { operation, string } from "./operation-schema";
import type { Call } from "./review";

const service = { serviceId: "string" };

// Owner-only fields and confirmations never become Agent parameters. Opening
// the proposal and reading its final outcome are separate operations.
export function createMcpOperations(mcp: McpController, currentCall: () => Call | undefined) {
  return {
    "mcp.open": operation("view", {}, () => mcp.open()),
    "mcp.close": operation("view", {}, () => mcp.close()),
    "mcp.list": operation("view", {}, () => mcp.list(currentCall()?.signal)),
    "mcp.add": operation("view", {}, () => mcp.edit(undefined, true)),
    "mcp.edit": operation("view", service, a => mcp.edit(string(a,"serviceId"), true)),
    "mcp.test": operation("view", service, a => mcp.propose({ op:"test", serviceId:string(a,"serviceId") }, true)),
    "mcp.refresh": operation("view", service, a => mcp.propose({ op:"refresh", serviceId:string(a,"serviceId") }, true)),
    "mcp.enable": operation("view", { ...service, enabled:"boolean" }, a =>
      mcp.propose({ op:"enable", serviceId:string(a,"serviceId"), enabled:Boolean(a.enabled) }, true)),
    "mcp.remove": operation("view", service, a => mcp.propose({ op:"remove", serviceId:string(a,"serviceId") }, true)),
    "mcp.permission": operation("view", { ...service, tool:"string", permission:"auto|ask|deny" }, a =>
      mcp.propose({ op:"permission", serviceId:string(a,"serviceId"), tool:string(a,"tool"),
        permission:string(a,"permission") as Permission }, true)),
    "mcp.cancel": operation("view", {}, () => mcp.cancel(true)),
    "mcp.exit": operation("view", {}, () => mcp.exit(currentCall()?.signal)),
  };
}
