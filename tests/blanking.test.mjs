import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readDocument} from "../ir/document.mjs";
import {getContract} from "../contract/policy.mjs";
import {Inspection} from "../audit/inspect.mjs";
import {IsolationError, projectUnit, projectBlankUnit} from "../audit/projection.mjs";
import {BlankWaiverError, BlankingRegistry, blankEligibility} from "../audit/blanking.mjs";
import {composeBlocks} from "../press/compose.mjs";
import {locateInLayout} from "../press/paginate.mjs";
import {deliveryPacket} from "../press/packet.mjs";
import {confirmDelivery, parseDelivery} from "../press/confirm.mjs";
import {Workspace} from "../desk/workspace.mjs";

const raw = () => JSON.parse(readFileSync(new URL("../samples/reed.json", import.meta.url), "utf8"));
const desk = () => new Workspace(raw());

function findNode(root, id) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.id === id) return node;
    stack.push(...(node.children ?? []));
  }
  return null;
}

test("blank marker rules: one para per section, must live inside the section", () => {
  const ws = desk();
  const inspection = ws.inspection;
  const registry = new BlankingRegistry();
  registry.mark(inspection, "quay", "quay-p");
  assert.deepEqual(registry.marker("quay"), "quay-p");
  assert.throws(() => registry.mark(inspection, "reed", "opening"), e => e.code === "kind");
  assert.throws(() => registry.mark(inspection, "reed", "quay-p"), e => e.code === "placement");
  assert.throws(() => registry.clear("reed"), e => e.code === "absent");
  registry.clear("quay");
  registry.mark(inspection, "reed", "intro");
  assert.throws(() => registry.mark(inspection, "reed", "first-note"), e => e.code === "one-per-unit");
  registry.clear("reed");
  assert.equal(registry.marker("quay"), null);
  assert.equal(registry.marker("reed"), null);
});

test("marked para with local rejection yields a blank plate without its text or attributes", () => {
  const ws = desk();
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  assert.equal(ws.inspection.canUse("quay"), false);
  const status = ws.blankStatus("quay");
  assert.equal(status.eligibility.allowed, true);
  const {plate} = ws.quick("proof", {unit: "quay"});
  assert.equal(plate.mode, "blank");
  assert.deepEqual(plate.blanks, [{source: "quay-p", reservedLines: 1}]);
  const blank = findNode(plate.projection.root, "quay-p");
  assert.equal(blank.kind, "blank");
  assert.deepEqual(blank.fields, {});
  assert.equal(blank.text, undefined);
  assert.equal(JSON.stringify(plate.projection.root).includes("退潮后的石阶"), false);
  assert.equal(JSON.stringify(plate.projection.root).includes("margin"), false);
  // 留白占真实行数且可按原标识定位
  const positions = locateInLayout(plate.layout, "quay-p");
  assert.equal(positions.length, 1);
  assert.ok(plate.layout.pages.every(page => page.anchors.some(a => a.node === "quay-p")));
  const lines = plate.layout.pages.flatMap(p => p.lines);
  assert.ok(lines.some(line => line.role === "blank" && line.source === "quay-p"));
  // 同节其余合格内容仍入样
  assert.ok(JSON.stringify(plate.projection.root).includes("岸线抄录"));
  assert.equal(ws.decision("quay").allowed, true);
  const receipt = ws.quick("deliver", {unit: "quay"});
  assert.equal(receipt.mode, "blank");
  const packet = deliveryPacket(receipt);
  assert.equal(packet.mode, "blank");
  assert.deepEqual(packet.blanks, [{source: "quay-p", reservedLines: 1}]);
  assert.equal(JSON.stringify(packet.tree).includes("退潮后的石阶"), false);
  assert.equal(confirmDelivery(ws.register, parseDelivery(JSON.stringify(packet))).ok, true);
});

test("unmarked rejected section still cannot be sampled at all", () => {
  const ws = desk();
  assert.throws(() => ws.quick("proof", {unit: "quay"}));
  assert.equal(ws.blankStatus("quay").marked, false);
});

test("rejection on an ancestor or another paragraph keeps the whole section isolated", () => {
  const doc = raw();
  const section = findNode(doc.root, "reed");
  // 在列表项里塞一个契约不接收的 divider，制造列表祖先链上的 placement 拒收
  const item = findNode(doc.root, "first");
  item.children.push({id: "stray-divider", kind: "divider"});
  const ws = new Workspace(doc);
  ws.quick("mark-blank", {unit: "reed", para: "intro"});
  const eligibility = ws.blankStatus("reed").eligibility;
  assert.equal(eligibility.allowed, false);
  assert.equal(eligibility.code, "outside");
  assert.throws(() => ws.quick("proof", {unit: "reed"}));
  // 同章另一段（order 列表内）有拒收，标记 intro 也不能放行
  const inspection = new Inspection(readDocument(doc), getContract("studio"));
  assert.ok(inspection.localIssues("reed").some(i => i.node === "stray-divider"));
});

test("once the marked para becomes compliant, the next proof carries real content", () => {
  const ws = desk();
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  const blankPlate = ws.quick("proof", {unit: "quay"}).plate;
  assert.equal(blankPlate.mode, "blank");
  ws.quick("edit", {action: {type: "attribute", id: "quay-p", field: "align", value: "start"}});
  // 留白段合格后，旧留白校样不再适用（须按实际内容重新取样）
  assert.equal(ws.decision("quay").code, "clean");
  assert.throws(() => ws.quick("deliver", {unit: "quay"}));
  const {plate} = ws.quick("proof", {unit: "quay"});
  assert.equal(plate.mode, "full");
  assert.deepEqual(plate.blanks, []);
  assert.ok(JSON.stringify(plate.projection.root).includes("退潮后的石阶"));
  const para = findNode(plate.projection.root, "quay-p");
  assert.equal(para.kind, "para");
  assert.equal(para.fields.align, "start");
  assert.equal(ws.decision("quay").code, "ready");
});

test("blank lines count against page capacity and overflow cannot be delivered", () => {
  const doc = raw();
  // 给 quay-p 一个很长的正文与一个坏属性，再切到袖珍本压缩页额
  const para = findNode(doc.root, "quay-p");
  para.children = Array.from({length: 12}, (_, n) => ({
    id: "long-run-" + n, kind: "run", text: "岸".repeat(128)
  }));
  const ws = new Workspace(doc, "pocket");
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  assert.equal(ws.blankStatus("quay").eligibility.allowed, true);
  const {plate} = ws.quick("proof", {unit: "quay"});
  assert.equal(plate.mode, "blank");
  const reserved = plate.blanks[0].reservedLines;
  assert.ok(reserved > 72, "留白应占超过六页的行数");
  const blankLines = plate.layout.pages.flatMap(p => p.lines).filter(l => l.role === "blank").length;
  assert.equal(blankLines, reserved);
  assert.equal(plate.layout.fits, false);
  assert.equal(ws.decision("quay").code, "capacity");
  assert.throws(() => ws.quick("deliver", {unit: "quay"}));
});

test("global document fault blocks even a blank proof", () => {
  const doc = raw();
  doc.root.kind = "cover";
  const ws = new Workspace(doc);
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  assert.equal(ws.blankStatus("quay").eligibility.code, "global");
  assert.throws(() => ws.quick("proof", {unit: "quay"}));
});

test("snapshot replay restores blank markers and blank receipts", () => {
  const ws = desk();
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  ws.quick("proof", {unit: "quay"});
  const receipt = ws.quick("deliver", {unit: "quay"});
  const restored = Workspace.restore(ws.snapshot());
  assert.equal(restored.blanking.marker("quay"), "quay-p");
  const plate = restored.proof("quay");
  assert.equal(plate.mode, "blank");
  assert.equal(restored.decision("quay").allowed, true);
  assert.equal(restored.register.receipt(receipt.serial).mode, "blank");
  const packet = deliveryPacket(restored.register.receipt(1));
  assert.equal(confirmDelivery(restored.register, parseDelivery(JSON.stringify(packet))).ok, true);
});

test("stale marker after the paragraph is removed stops blank sampling", () => {
  const ws = desk();
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  ws.quick("edit", {action: {type: "remove", id: "quay-p"}});
  // 删除后 section 因 too-few 仍隔离，标记已悬空
  assert.equal(ws.blankStatus("quay").eligibility.code, "stale");
  assert.throws(() => ws.quick("proof", {unit: "quay"}));
});

test("blank marker on a clean section produces a normal full plate", () => {
  const ws = desk();
  ws.quick("mark-blank", {unit: "reed", para: "intro"});
  assert.equal(ws.blankStatus("reed").eligibility.code, "clean");
  const {plate} = ws.quick("proof", {unit: "reed"});
  assert.equal(plate.mode, "full");
  assert.ok(JSON.stringify(plate.projection.root).includes("晨间记录"));
});

test("blank projection throws when used outside the waiver path", () => {
  const ws = desk();
  assert.throws(() => projectUnit(ws.inspection, "quay"), IsolationError);
  const projection = projectBlankUnit(ws.inspection, "quay", "quay-p", 2);
  assert.equal(projection.blank, "quay-p");
  const blocks = composeBlocks(projection);
  const blank = blocks.find(b => b.role === "blank");
  assert.equal(blank.reservedLines, 2);
});

test("mark-blank journal events do not advance the manuscript revision", () => {
  const ws = desk();
  const before = ws.revision;
  ws.quick("mark-blank", {unit: "quay", para: "quay-p"});
  ws.quick("clear-blank", {unit: "quay"});
  assert.equal(ws.revision, before);
});

test("registry snapshot round trip ignores malformed stored markers", () => {
  const restored = BlankingRegistry.restore({quay: "quay-p", reed: 3, atlas: null});
  assert.equal(restored.marker("quay"), "quay-p");
  assert.equal(restored.marker("reed"), null);
  assert.equal(restored.marker("atlas"), null);
});

test("blank eligibility helper rejects unknown units", () => {
  const ws = desk();
  const registry = new BlankingRegistry();
  const result = blankEligibility(ws.inspection, registry, "missing-section");
  assert.equal(result.allowed, false);
  assert.equal(result.code, "removed");
  assert.throws(() => registry.mark(ws.inspection, "missing", "intro"), BlankWaiverError);
});
