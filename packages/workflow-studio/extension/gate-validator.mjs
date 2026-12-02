const MERMAID_HEADER_RE = /\b(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|C4Context|C4Container|C4Component|mindmap|gantt|xychart-beta)\b/i;

function extractChecklistItems(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const lists = [];
      for (const value of Object.values(parsed)) {
        if (Array.isArray(value)) lists.push(...value);
      }
      if (lists.length > 0) return lists;
    }
  } catch {
    // Fall back to line-based markdown checklist parsing
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:[-*+]|\d+[.)]|\[[ xX]\])/.test(line) || line.includes(':'));
}

function hasHeading(text, heading) {
  const needle = String(heading ?? '').trim();
  if (!needle) return true;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mdHeading = new RegExp(`(^|\\n)\\s*(?:#{1,6}\\s+|\\*\\*|【).*${escaped}`, 'i');
  return mdHeading.test(text) || text.toLowerCase().includes(needle.toLowerCase());
}

export function validateArtifact(slotDef, artifact) {
  const failures = [];
  const text = String(artifact?.contentText ?? '').trim();
  const fileRef = String(artifact?.fileRef ?? '').trim();
  const blobSha256 = String(artifact?.blobSha256 ?? '').trim();
  const hasPayload = Boolean(text || fileRef || blobSha256);

  if (slotDef.required !== false && !hasPayload) {
    failures.push({
      slotKey: slotDef.key,
      rule: 'required',
      expected: '非空内容、文件路径引用或附件',
      actual: '空',
    });
    return { valid: false, failures };
  }

  if (!hasPayload) {
    return { valid: true, failures: [] };
  }

  if (slotDef.kind === 'mermaid' && !MERMAID_HEADER_RE.test(text) && !fileRef && !blobSha256) {
    failures.push({
      slotKey: slotDef.key,
      rule: 'containsMermaidDiagram',
      expected: '包含有效的 Mermaid 图声明（如 flowchart / sequenceDiagram / graph）或图文件引用',
      actual: '未检测到 Mermaid 图声明',
    });
  }

  if (slotDef.kind === 'file_ref' && !fileRef && !blobSha256 && !text) {
    failures.push({
      slotKey: slotDef.key,
      rule: 'file_ref',
      expected: '提供本地文件路径引用或附件',
      actual: '未提供路径或附件',
    });
  }

  for (const rule of slotDef.rules || []) {
    if (!rule || typeof rule !== 'object') continue;
    switch (rule.type) {
      case 'minLength': {
        const min = Number(rule.value) || 0;
        if (text.length < min) {
          failures.push({
            slotKey: slotDef.key,
            rule: 'minLength',
            expected: `正文不少于 ${min} 字符`,
            actual: `${text.length} 字符`,
          });
        }
        break;
      }
      case 'maxLength': {
        const max = Number(rule.value) || 200_000;
        if (text.length > max) {
          failures.push({
            slotKey: slotDef.key,
            rule: 'maxLength',
            expected: `正文不超过 ${max} 字符`,
            actual: `${text.length} 字符`,
          });
        }
        break;
      }
      case 'requiredHeadings': {
        const required = Array.isArray(rule.headings) ? rule.headings : [];
        const missing = required.filter((h) => !hasHeading(text, h));
        if (missing.length > 0) {
          failures.push({
            slotKey: slotDef.key,
            rule: 'requiredHeadings',
            expected: `需包含章节/关键词：${required.join('、')}`,
            actual: `缺少：${missing.join('、')}`,
          });
        }
        break;
      }
      case 'containsMermaidDiagram': {
        const types = Array.isArray(rule.diagramTypes) && rule.diagramTypes.length > 0
          ? rule.diagramTypes
          : ['flowchart', 'graph', 'sequenceDiagram', 'classDiagram', 'stateDiagram', 'erDiagram', 'C4Context'];
        const matched = types.some((t) => new RegExp(`\\b${String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
        if (!matched && !fileRef && !blobSha256) {
          failures.push({
            slotKey: slotDef.key,
            rule: 'containsMermaidDiagram',
            expected: `需包含以下任一 Mermaid 图声明：${types.join(', ')}`,
            actual: '未匹配到有效图声明',
          });
        }
        break;
      }
      case 'minItems': {
        const minItems = Number(rule.value) || 1;
        const items = extractChecklistItems(text);
        if (items.length < minItems) {
          failures.push({
            slotKey: slotDef.key,
            rule: 'minItems',
            expected: `至少包含 ${minItems} 条清单项`,
            actual: `${items.length} 条`,
          });
        }
        break;
      }
      case 'regex': {
        const pattern = String(rule.pattern ?? '');
        if (pattern && pattern.length <= 200) {
          try {
            const re = new RegExp(pattern, rule.flags === 'i' ? 'i' : '');
            if (!re.test(text)) {
              failures.push({
                slotKey: slotDef.key,
                rule: 'regex',
                expected: rule.message || `需匹配规则 /${pattern}/`,
                actual: '未匹配',
              });
            }
          } catch {
            // Ignore malformed user regex rather than crashing validation
          }
        }
        break;
      }
      default:
        break;
    }
  }

  return { valid: failures.length === 0, failures };
}

/**
 * Evaluates full node gate readiness (inputs + outputs + human approval policy).
 */
export function evaluateNodeGate(nodeDef, latestArtifacts, upstreamLookup, nodeState) {
  const missingInputs = [];
  const missingOutputs = [];
  const failedRules = [];

  for (const inputDef of nodeDef.inputs || []) {
    if (inputDef.kind === 'upstream_artifact' && inputDef.fromNodeKey) {
      const upstream = upstreamLookup?.(inputDef.fromNodeKey, inputDef.fromSlotKey);
      if (inputDef.required !== false && !upstream) {
        missingInputs.push({
          slotKey: inputDef.key,
          label: inputDef.label,
          kind: inputDef.kind,
          fromNodeKey: inputDef.fromNodeKey,
          fromSlotKey: inputDef.fromSlotKey || null,
        });
      }
      continue;
    }
    const artifact = latestArtifacts.get(`input:${inputDef.key}`);
    const check = validateArtifact(inputDef, artifact);
    if (!check.valid) {
      if (!artifact) {
        missingInputs.push({ slotKey: inputDef.key, label: inputDef.label, kind: inputDef.kind });
      } else {
        failedRules.push(...check.failures);
      }
    }
  }

  for (const outputDef of nodeDef.outputs || []) {
    const artifact = latestArtifacts.get(`output:${outputDef.key}`);
    const check = validateArtifact(outputDef, artifact);
    if (!check.valid) {
      if (!artifact) {
        missingOutputs.push({
          slotKey: outputDef.key,
          label: outputDef.label,
          kind: outputDef.kind,
          rules: outputDef.rules || [],
        });
      } else {
        failedRules.push(...check.failures);
      }
    }
  }

  const allInputsReady = missingInputs.length === 0;
  const allOutputsReady = missingOutputs.length === 0 && failedRules.length === 0;
  const allRulesPassed = allInputsReady && allOutputsReady;
  const requiresHumanApproval = nodeDef.gate?.humanApproval === 'required';
  const humanApproved = nodeState?.status === 'passed';
  const canAutoAdvance = allRulesPassed && !requiresHumanApproval;

  let nextActionHint = '所有校验已满足，可推进至下一阶段。';
  if (!allInputsReady) {
    nextActionHint = `缺少必填输入：${missingInputs.map((i) => `${i.label}(${i.slotKey})`).join('、')}。请引导用户补充或先完成上游节点。`;
  } else if (missingOutputs.length > 0) {
    nextActionHint = `缺少必填输出：${missingOutputs.map((o) => `${o.label}(${o.slotKey})`).join('、')}。请调用 workflow_submit_artifact 提交规范产物。`;
  } else if (failedRules.length > 0) {
    nextActionHint = `以下产物未通过校验：${failedRules.map((f) => `${f.slotKey}(${f.expected})`).join('；')}。请修订后重新提交。`;
  } else if (requiresHumanApproval && !humanApproved) {
    nextActionHint = '所有机器校验已通过！本节点开启了人工拍板门禁（模型无审批权限），请告知用户在「开发流程」面板审阅产物并点击【拍板通过并放行】。';
  }

  return {
    allInputsReady,
    allOutputsReady,
    allRulesPassed,
    missingInputs,
    missingOutputs,
    failedRules,
    requiresHumanApproval,
    humanApproved,
    canAutoAdvance,
    nextActionHint,
  };
}
