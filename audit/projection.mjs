export class IsolationError extends Error {
  constructor(unit, issues) {
    super("章节 " + unit + " 待校，无法取稿");
    this.name = "IsolationError";
    this.unit = unit;
    this.reasons = issues.map(issue => ({
      node: issue.node,
      code: issue.code,
      field: issue.field
    }));
  }
}

function copyApproved(node, contract) {
  const result = {
    id: node.id,
    kind: node.kind,
    fields: contract.resolveFields(node),
    children: node.children.map(child => copyApproved(child, contract))
  };
  if (contract.rule(node.kind).text) result.text = node.text;
  return result;
}

export function projectUnit(inspection, unit) {
  const issues = inspection.blockers(unit);
  if (issues.length) throw new IsolationError(unit, issues);
  const row = inspection.index.row(unit);
  return {
    edition: inspection.contract.name,
    document: inspection.document.key,
    unit,
    root: copyApproved(row.node, inspection.contract)
  };
}

function copyTolerant(node, contract, blankPara) {
  // 留白段之外的节点都已通过校验；只对留白段做容错，弃用其不合格的非 run 子项与取值。
  if (node.id === blankPara.id) {
    return {
      id: node.id,
      kind: "blank",
      fields: {},
      reservedLines: null,
      children: []
    };
  }
  const rule = contract.rule(node.kind);
  const result = {
    id: node.id,
    kind: node.kind,
    fields: rule ? contract.resolveFields(node) : {},
    children: []
  };
  for (const child of node.children) {
    if (rule && !rule.children.includes(child.kind)) continue;
    const copy = copyTolerant(child, contract, blankPara);
    if (copy.kind === "blank" || contract.rule(copy.kind)) {
      result.children.push(copy);
    }
  }
  if (rule?.text && Object.hasOwn(node, "text")) result.text = node.text;
  return result;
}

// 留白校样：被标记的正文段替换为可定位的空白版位，原正文与属性不进入印张。
export function projectBlankUnit(inspection, unit, paraId, reservedLines) {
  const section = inspection.index.row(unit).node;
  if (section.id !== unit) throw new RangeError("留白取样须以章节为单位");
  const para = inspection.index.row(paraId).node;
  if (para.kind !== "para" || !inspection.index.contains(unit, paraId)) {
    throw new RangeError("留白标记须指向本节内的正文段");
  }
  if (!Number.isSafeInteger(reservedLines) || reservedLines < 1) {
    throw new RangeError("留白须占用真实行数");
  }
  const root = copyTolerant(section, inspection.contract, para);
  const blank = (function find(node) {
    if (node.id === paraId && node.kind === "blank") return node;
    for (const child of node.children) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  })(root);
  if (!blank) throw new Error("留白版位未能入样");
  blank.reservedLines = reservedLines;
  Object.freeze(blank);
  return {
    edition: inspection.contract.name,
    document: inspection.document.key,
    unit,
    blank: paraId,
    root
  };
}

// 用容错投影测算留白段按原内容本应占用的行数（不含本块之外的任何拒收节点）。
export function tolerantSectionProjection(inspection, unit) {
  const section = inspection.index.row(unit).node;
  const sentinel = {id: null};
  const root = copyTolerant(section, inspection.contract, sentinel);
  return {
    edition: inspection.contract.name,
    document: inspection.document.key,
    unit,
    root
  };
}

export function walkProjection(root, callback) {
  function walk(node, ancestors) {
    callback(node, ancestors);
    for (const child of node.children) walk(child, [...ancestors, node]);
  }
  walk(root, []);
}

export function projectionInventory(projection) {
  const kinds = new Map();
  const fields = new Map();
  let characters = 0;
  let maxDepth = 0;
  walkProjection(projection.root, (node, ancestors) => {
    kinds.set(node.kind, (kinds.get(node.kind) ?? 0) + 1);
    for (const [name, value] of Object.entries(node.fields)) {
      const key = [node.kind, name, String(value)].join(".");
      fields.set(key, (fields.get(key) ?? 0) + 1);
    }
    maxDepth = Math.max(maxDepth, ancestors.length);
    if (node.text) characters += Array.from(node.text).length;
  });
  return {
    unit: projection.unit,
    kinds: Object.fromEntries(kinds),
    fields: Object.fromEntries(fields),
    characters,
    maxDepth
  };
}
