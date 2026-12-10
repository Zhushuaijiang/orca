#!/usr/bin/env node
/**
 * 东昉医疗 HIS 锚点插件与 MagicAPI 双端开发本机 stdio MCP 服务 (`his-plugin-dev`)
 *
 * - 零第三方 npm 依赖（Node 18+ 原生模块）
 * - MCP JSON-RPC 2.0 over stdio（协议版本 2024-11-05，兼容换行分隔与 Content-Length 帧）
 * - 暴露 6 组 14 个工具，严禁向 stdout 打印非 JSON-RPC 日志
 */
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redactSecrets } from './lib/env_config.mjs';
import { dispatchToolCall, TOOL_DEFINITIONS } from './lib/tools.mjs';

export const SERVER_INFO = {
  name: 'his-plugin-dev',
  version: '1.0.0',
};
export const PROTOCOL_VERSION = '2024-11-05';

export async function handleJsonRpcMessage(msg, deps = {}) {
  if (!msg || typeof msg !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const { id, method, params } = msg;

  // Notifications have no id -> no response required
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: {},
        },
        serverInfo: SERVER_INFO,
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id: id ?? null, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        tools: TOOL_DEFINITIONS,
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    try {
      const output = await dispatchToolCall(toolName, toolArgs, deps);
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(output, null, 2),
            },
          ],
          isError: false,
        },
      };
    } catch (err) {
      const payload = {
        ok: false,
        errorCode: err?.code || 'TOOL_EXECUTION_ERROR',
        error: redactSecrets(err?.message || String(err)),
      };
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
          isError: true,
        },
      };
    }
  }

  if (id === undefined) {
    return null;
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

function startStdioServer() {
  let buffer = Buffer.alloc(0);
  let framingMode = null; // 'lsp' (Content-Length) | 'ndjson'

  const writeResponse = (resp) => {
    if (!resp) return;
    const text = JSON.stringify(resp);
    if (framingMode === 'lsp') {
      const bytes = Buffer.from(text, 'utf8');
      process.stdout.write(`Content-Length: ${bytes.length}\r\n\r\n`);
      process.stdout.write(bytes);
    } else {
      process.stdout.write(text + '\n');
    }
  };

  let processing = Promise.resolve();
  const enqueue = (rawJsonStr) => {
    processing = processing
      .then(async () => {
        let parsed;
        try {
          parsed = JSON.parse(rawJsonStr);
        } catch (err) {
          writeResponse({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: `Parse error: ${err.message}` },
          });
          return;
        }
        const reply = await handleJsonRpcMessage(parsed);
        writeResponse(reply);
      })
      .catch((err) => {
        process.stderr.write(`[his-plugin-dev] internal error: ${redactSecrets(err?.message || String(err))}\n`);
      });
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      // Detect Content-Length header framing vs newline-delimited JSON
      const preview = buffer.subarray(0, Math.min(buffer.length, 64)).toString('utf8');
      if (framingMode === 'lsp' || /^Content-Length:\s*\d+/i.test(preview.trimStart())) {
        framingMode = 'lsp';
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const altSepIdx = sepIdx >= 0 ? sepIdx : buffer.indexOf('\n\n');
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (altSepIdx < 0) break;
        const headerText = buffer.subarray(0, altSepIdx).toString('utf8');
        const m = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buffer = buffer.subarray(altSepIdx + sepLen);
          continue;
        }
        const bodyLen = Number(m[1]);
        const bodyStart = altSepIdx + sepLen;
        if (buffer.length < bodyStart + bodyLen) break;
        const bodyStr = buffer.subarray(bodyStart, bodyStart + bodyLen).toString('utf8');
        buffer = buffer.subarray(bodyStart + bodyLen);
        enqueue(bodyStr);
      } else {
        framingMode = framingMode || 'ndjson';
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx < 0) break;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (line) enqueue(line);
      }
    }
  };

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')]);
    drainBuffer();
  });

  process.stdin.on('end', () => {
    const rest = buffer.toString('utf8').trim();
    if (rest && framingMode !== 'lsp') {
      enqueue(rest);
    }
    processing.finally(() => {
      process.exitCode = 0;
    });
  });

  process.stdin.resume();
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isMainEntry()) {
  startStdioServer();
}
