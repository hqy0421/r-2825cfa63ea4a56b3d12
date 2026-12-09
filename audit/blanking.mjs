// 章节留白：编辑可在每一节至多标记一个正文段，允许其在本地拒收时以留白版位入样。

export class BlankWaiverError extends Error {
  constructor(code, detail) {
    super(detail);
    this.name = "BlankWaiverError";
    this.code = code;
  }
}

export class BlankingRegistry {
  #byUnit = new Map();

  marker(unit) {
    return this.#byUnit.get(unit) ?? null;
  }

  markerForNode(nodeId) {
    for (const [unit, paraId] of this.#byUnit) {
      if (paraId === nodeId) return {unit, para: paraId};
    }
    return null;
  }

  mark(inspection, unit, paraId) {
    const index = inspection.index;
    if (!index.units().includes(unit)) {
      throw new BlankWaiverError("unit", "留白标记须指定稿中存在的章节");
    }
    if (index.row(paraId).unit !== unit) {
      throw new BlankWaiverError("placement", "留白正文段必须位于所标记的章节内");
    }
    if (index.row(paraId).node.kind !== "para") {
      throw new BlankWaiverError("kind", "只允许标记正文段留白");
    }
    const current = this.#byUnit.get(unit);
    if (current && current !== paraId) {
      throw new BlankWaiverError("one-per-unit", "一节只能有一个留白正文段");
    }
    this.#byUnit.set(unit, paraId);
    return {unit, para: paraId};
  }

  clear(unit) {
    if (!this.#byUnit.has(unit)) {
      throw new BlankWaiverError("absent", "本节没有留白标记");
    }
    const para = this.#byUnit.get(unit);
    this.#byUnit.delete(unit);
    return {unit, para};
  }

  snapshot() {
    return Object.fromEntries(this.#byUnit);
  }

  static restore(markers) {
    const registry = new BlankingRegistry();
    if (markers && typeof markers === "object" && !Array.isArray(markers)) {
      for (const [unit, para] of Object.entries(markers)) {
        if (typeof para === "string") registry.#byUnit.set(unit, para);
      }
    }
    return registry;
  }
}

// 留白校样准入：全局无拒收，且本节所有本地拒收都落在被标记正文段的子树内。
export function blankEligibility(inspection, registry, unit) {
  if (!inspection.index.units().includes(unit)) {
    return {allowed: false, code: "removed", detail: "底稿中已没有该节", para: null};
  }
  if (inspection.localIssues(null).length) {
    return {allowed: false, code: "global", detail: "整稿待校，留白校样同样不能取样", para: null};
  }
  const marker = registry.marker(unit);
  if (!marker) {
    return {allowed: false, code: "unmarked", detail: "本节尚未标记可留白的正文段", para: null};
  }
  if (!inspection.index.has(marker)) {
    return {allowed: false, code: "stale", detail: "留白正文段已不在底稿", para: marker};
  }
  if (inspection.index.row(marker).unit !== unit ||
      inspection.index.row(marker).node.kind !== "para") {
    return {allowed: false, code: "stale", detail: "留白标记已不指向本节正文段", para: marker};
  }
  const blockers = inspection.localIssues(unit);
  if (!blockers.length) {
    return {allowed: false, code: "clean", detail: "留白段已合格，按实际内容取样", para: marker};
  }
  const outside = blockers.filter(issue => !inspection.index.contains(marker, issue.node));
  if (outside.length) {
    return {
      allowed: false,
      code: "outside",
      detail: "留白段之外仍有拒收（含祖先），本节继续隔离",
      para: marker,
      blockers: outside
    };
  }
  return {
    allowed: true,
    code: "blank",
    detail: "可为本地拒收的正文段保留留白版位",
    para: marker,
    blockers
  };
}
