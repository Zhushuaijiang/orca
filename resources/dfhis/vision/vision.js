#!/usr/bin/env node
/**
 * 独立识图脚本 — 调用 OpenCode Go 的 deepseek-v4.1-flash。
 *
 * 用法:
 *   node vision.js <图片路径> [问题]
 *   node vision.js --url <图片链接> [问题]
 *   node vision.js --model <模型名> <图片路径> [问题]
 *     （--model 可选，默认取 VISION_MODEL 环境变量）
 *
 * 依赖:
 *   npm install dotenv (可选，如果有 .env 文件)
 *   OPENCODE_API_KEY 环境变量 或 同目录 .env 文件（可覆盖内置 Key）
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

// 尝试加载 .env（先找当前目录，再找脚本所在目录）
try { require("dotenv").config(); } catch {}
try { require("dotenv").config({ path: path.resolve(__dirname, ".env") }); } catch {}

const BASE_URL = process.env.OPENCODE_BASE_URL || process.env.VISION_BASE_URL || "https://opencode.ai/zen/go/v1";
function readManagedVisionApiKey() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "vision.config.json"), "utf8"));
    return typeof cfg.apiKey === "string" ? cfg.apiKey.trim() : "";
  } catch {
    return "";
  }
}
const API_KEY = process.env.OPENCODE_API_KEY || process.env.VISION_API_KEY || readManagedVisionApiKey();
const MODEL = process.env.VISION_MODEL || "deepseek-v4.1-flash";

function parseArgs() {
  const argv = process.argv.slice(2);
  let imageSource = "", prompt = "", isUrl = false, model = "";

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url" && argv[i + 1]) {
      isUrl = true;
      imageSource = argv[++i];
    } else if (argv[i] === "--model" && argv[i + 1]) {
      model = argv[++i];
    } else if (!imageSource && !argv[i].startsWith("--")) {
      imageSource = argv[i];
    } else if (imageSource && !argv[i].startsWith("--")) {
      prompt = prompt ? prompt + " " + argv[i] : argv[i];
    }
  }
  if (!prompt) prompt = "请详细描述这张图片的内容。";
  return { imageSource, prompt, isUrl, model };
}

function resolveImageUrl(source, isUrl) {
  if (isUrl) return source;
  const resolved = path.resolve(source);
  if (!fs.existsSync(resolved)) throw new Error(`文件不存在: ${resolved}`);
  const ext = path.extname(resolved).toLowerCase().replace(".", "");
  const mimeMap = { jpg: "jpeg", jpeg: "jpeg", png: "png", gif: "gif", webp: "webp", bmp: "bmp" };
  const data = fs.readFileSync(resolved);
  return `data:image/${mimeMap[ext] || "jpeg"};base64,${data.toString("base64")}`;
}

function request(payload) {
  const url = new URL(BASE_URL.replace(/\/?$/, "/") + "chat/completions");
  const body = JSON.stringify(payload);
  const transport = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        // Go 拒绝缺会话头的请求，并要求客户端自报 User-Agent，不能用通用 HTTP 库名。
        "User-Agent": "df-vision/1.0",
        "x-opencode-session": process.env.OPENCODE_SESSION || `ses_${crypto.randomUUID().replace(/-/g, "")}`,
      },
      timeout: 120000,
    }, (res) => {
      let data = "";
      res.on("data", (c) => data += c);
      res.on("end", () => {
        if (res.statusCode >= 400) return reject(new Error(`API ${res.statusCode}: ${data.slice(0, 300)}`));
        try {
          const message = JSON.parse(data)?.choices?.[0]?.message;
          const content = message?.content;
          const text = Array.isArray(content)
            ? content.map((part) => part?.text || "").join("")
            : content;
          resolve(text || message?.reasoning_content || data);
        } catch { resolve(data); }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("请求超时（120s）"));
    });
    req.write(body);
    req.end();
  });
}

async function main() {
  if (!API_KEY) {
    console.error("请设置 OPENCODE_API_KEY 环境变量或在 .env 文件中配置。");
    console.error("获取 Key: https://opencode.ai/docs/go/");
    process.exit(1);
  }
  const { imageSource, prompt, isUrl, model } = parseArgs();
  if (!imageSource) {
    console.error("用法: node vision.js <图片路径> [问题]");
    console.error("      node vision.js --url <图片链接> [问题]");
    console.error("      node vision.js --model <模型名> <图片路径> [问题]");
    process.exit(1);
  }
  try {
    const imageUrl = resolveImageUrl(imageSource, isUrl);
    const result = await request({
      model: model || MODEL,
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: imageUrl } },
        { type: "text", text: prompt },
      ]}],
      stream: false,
      max_tokens: 1024,
      // 默认思考会吃掉 max_tokens，正文 content 变成空字符串。识图只要直接描述。
      thinking: { type: "disabled" },
    });
    console.log(result);
  } catch (err) {
    console.error("识图失败:", err.message);
    process.exit(1);
  }
}

main();
