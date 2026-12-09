import {
  projectUnit,
  projectBlankUnit,
  tolerantSectionProjection,
  projectionInventory
} from "../audit/projection.mjs";
import {blankEligibility} from "../audit/blanking.mjs";
import {composeBlocks, breakLines} from "./compose.mjs";
import {paginate, checkPagination, locateInLayout} from "./paginate.mjs";

function freezePlate(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezePlate(item);
    Object.freeze(value);
  }
  return value;
}

function measureReservedLines(inspection, unit, paraId) {
  const tolerant = tolerantSectionProjection(inspection, unit);
  const blocks = composeBlocks(tolerant);
  const block = blocks.find(item => item.source === paraId);
  if (!block) return 1;
  return Math.max(1, breakLines(block, inspection.contract.layout.columns).length);
}

export function preparePlate(inspection, revision, unit, registry = null) {
  const marker = registry?.marker(unit) ?? null;
  const localBlocked = inspection.localIssues(unit).length > 0;
  let projection;
  let mode = "full";
  let blanks = [];
  if (marker && localBlocked) {
    const eligibility = blankEligibility(inspection, registry, unit);
    if (!eligibility.allowed) throw new Error(eligibility.detail);
    const reservedLines = measureReservedLines(inspection, unit, marker);
    projection = projectBlankUnit(inspection, unit, marker, reservedLines);
    mode = "blank";
    blanks = [{source: marker, reservedLines}];
  } else {
    projection = projectUnit(inspection, unit);
  }
  const blocks = composeBlocks(projection);
  const layout = paginate(blocks, inspection.contract.layout);
  checkPagination(layout, blocks);
  return freezePlate({
    document: inspection.document.key,
    edition: inspection.contract.name,
    revision,
    unit,
    mode,
    blanks,
    title: inspection.index.unitLabel(unit),
    projection,
    inventory: projectionInventory(projection),
    layout
  });
}

export function releaseDecision(inspection, revision, plate, registry = null) {
  if (!plate) return {allowed: false, code: "absent", detail: "先制作本节校样"};
  if (plate.document !== inspection.document.key) {
    return {allowed: false, code: "document", detail: "校样属于另一稿"};
  }
  if (!inspection.index.units().includes(plate.unit)) {
    return {allowed: false, code: "removed", detail: "底稿中已没有该节"};
  }
  const marker = registry?.marker(plate.unit) ?? null;
  if (plate.mode === "blank") {
    const eligibility = blankEligibility(inspection, registry, plate.unit);
    if (!eligibility.allowed) {
      return {allowed: false, code: eligibility.code, detail: eligibility.detail};
    }
    if (eligibility.para !== plate.blanks[0]?.source) {
      return {allowed: false, code: "waiver", detail: "留白标记已更换，请重新取样"};
    }
  } else if (!inspection.canUse(plate.unit)) {
    return {allowed: false, code: "isolated", detail: "当前底稿有待校理由"};
  }
  if (plate.edition !== inspection.contract.name) {
    return {allowed: false, code: "edition", detail: "校样所用版别已变更"};
  }
  if (plate.revision !== revision) {
    return {allowed: false, code: "revision", detail: "底稿已改，请重新取样"};
  }
  if (!plate.layout.fits) {
    return {allowed: false, code: "capacity", detail: "校样超过本版页额"};
  }
  return {
    allowed: true,
    code: plate.mode === "blank" ? "blank-ready" : "ready",
    detail: plate.mode === "blank" ? "留白校样可交印" : "可交印"
  };
}

export function inspectPlateNode(plate, id) {
  const stack = [plate.projection.root];
  while (stack.length) {
    const node = stack.pop();
    if (node.id === id) {
      const positions = locateInLayout(plate.layout, id);
      return {
        id,
        kind: node.kind,
        fields: node.fields,
        text: node.text ?? null,
        children: node.children.map(child => child.id),
        positions
      };
    }
    stack.push(...node.children);
  }
  return null;
}

export function comparePlates(left, right) {
  if (left.document !== right.document || left.unit !== right.unit) {
    throw new Error("只能对读同一稿同一节的校样");
  }
  const changes = [];
  for (let index = 0; index < Math.max(left.layout.pages.length, right.layout.pages.length); index++) {
    const a = left.layout.pages[index]?.lines ?? [];
    const b = right.layout.pages[index]?.lines ?? [];
    for (let line = 0; line < Math.max(a.length, b.length); line++) {
      const first = a[line];
      const second = b[line];
      if (JSON.stringify(first) === JSON.stringify(second)) continue;
      changes.push({
        page: index + 1,
        line: line + 1,
        before: first?.text ?? null,
        after: second?.text ?? null,
        oldSource: first?.source ?? null,
        newSource: second?.source ?? null
      });
    }
  }
  return {
    from: left.revision,
    to: right.revision,
    beforePages: left.layout.pages.length,
    afterPages: right.layout.pages.length,
    changes
  };
}
