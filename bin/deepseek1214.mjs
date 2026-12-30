#!/usr/bin/env node
// Interactive DeepSeek Harness terminal routed through a configured model gateway.
import { interactiveDshMain } from '../src/dsh.mjs';

try {
  const code = await interactiveDshMain();
  process.exitCode = Number.isInteger(code) ? code : 0;
} catch (e) {
  const known = {
    dsh_credentials_unavailable: '找不到 DeepSeek Harness 的网关凭据文件，请先完成配置。',
    dsh_key_unavailable: 'DeepSeek Harness 的网关密钥不可用，请检查凭据文件。',
    dsh_gateway_unavailable: '未配置模型网关地址，请设置环境变量 DSH_GATEWAY_URL。',
    session_in_use: '这个 DeepSeek 会话已经在另一个终端中运行。',
    session_exists: '这个会话标识已存在，请使用 --resume 继续已有会话。',
    not_found: '找不到这个 DeepSeek 会话。',
    bad_session_id: '会话标识格式不正确。',
    dsh_unavailable: '无法启动 DeepSeek Harness，请检查 dsh 是否可用。',
    dsh_failed: 'DeepSeek Harness 本轮没有成功完成。',
  };
  process.stderr.write(`deepseek1214: ${known[e?.code] || '运行失败（' + String(e?.code || 'error') + '）'}\n`);
  process.exitCode = 1;
}
