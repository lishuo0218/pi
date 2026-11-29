// The app-wide singletons: one session, one tool store, one todo store and one
// RPC connection. The shell owns their lifecycle; the components that render
// from them subscribe to the same instances.
import { RpcConnection } from "./rpc-connection";
import { SessionStore } from "./session-store";
import { TodoStore } from "./todo-store";
import { ToolStore } from "./tool-store";

export const store = new SessionStore();
export const tools = new ToolStore();
export const todo = new TodoStore();
export const conn = new RpcConnection();
