import {readDocument} from "../ir/document.mjs";
import {describeChange} from "../ir/edit.mjs";
import {getContract} from "../contract/policy.mjs";
import {compareContracts, compareInspections} from "../contract/compare.mjs";
import {Inspection} from "../audit/inspect.mjs";
import {ReturnQueue} from "../review/queue.mjs";
import {simulateEdit, planCorrection} from "../review/amend.mjs";
import {BlankingRegistry, blankEligibility} from "../audit/blanking.mjs";
import {preparePlate, releaseDecision, comparePlates} from "../press/plate.mjs";
import {PressRegister} from "../press/register.mjs";

export class Workspace {
  #inspection;
  #revision = 1;
  #register = new PressRegister();
  #plates = new Map();
  #blanking = new BlankingRegistry();
  #history = [];
  #journal = [];
  #origin;

  constructor(raw, edition = "studio") {
    const document = readDocument(raw);
    this.#origin = {document, edition};
    this.#inspection = new Inspection(document, getContract(edition));
  }

  get revision() {
    return this.#revision;
  }

  get inspection() {
    return this.#inspection;
  }

  get register() {
    return this.#register;
  }

  get document() {
    return this.#inspection.document;
  }

  get edition() {
    return this.#inspection.contract.name;
  }

  queue() {
    return new ReturnQueue(this.#inspection);
  }

  get blanking() {
    return this.#blanking;
  }

  blankStatus(unit) {
    const para = this.#blanking.marker(unit);
    if (!para) return {marked: false, para: null, eligibility: null};
    return {
      marked: true,
      para,
      eligibility: blankEligibility(this.#inspection, this.#blanking, unit)
    };
  }

  compareEdition(name) {
    const target = getContract(name);
    const next = new Inspection(this.document, target);
    return {
      contract: compareContracts(this.#inspection.contract, target),
      impact: compareInspections(this.#inspection, next),
      next: next.overview()
    };
  }

  proof(unit) {
    return this.#plates.get(unit) ?? null;
  }

  decision(unit) {
    return releaseDecision(this.#inspection, this.#revision, this.proof(unit), this.#blanking);
  }

  inspectRevision() {
    return this.#history.map(entry => structuredClone(entry));
  }

  preview(action) {
    return simulateEdit(this.#inspection, action);
  }

  #advance(next, event, changes) {
    this.#history.push({
      from: this.#revision,
      to: this.#revision + 1,
      edition: next.contract.name,
      type: event.type,
      changes,
      beforeIssues: this.#inspection.issues.length,
      afterIssues: next.issues.length
    });
    this.#revision++;
    this.#inspection = next;
    return {revision: this.#revision, changes};
  }

  #perform(event) {
    switch (event.type) {
      case "edit": {
        const result = this.preview(event.action);
        if (!result.changes.length) throw new Error("底稿内容相同");
        return this.#advance(result.next, event, result.changes);
      }
      case "correction": {
        const result = planCorrection(this.#inspection, event.reason, event.action);
        return this.#advance(result.next, event, result.changes);
      }
      case "replace-draft": {
        const doc = readDocument(event.document);
        if (doc.key !== this.document.key) throw new Error("须保留稿号");
        const changes = describeChange(this.document, doc);
        if (!changes.length && doc.title === this.document.title) throw new Error("稿件相同");
        return this.#advance(new Inspection(doc, this.#inspection.contract), event, changes);
      }
      case "edition": {
        const contract = getContract(event.name);
        if (contract.name === this.edition) throw new Error("已在使用此版别");
        return this.#advance(new Inspection(this.document, contract), event, []);
      }
      case "proof": {
        const next = preparePlate(this.#inspection, this.#revision, event.unit, this.#blanking);
        const previous = this.proof(event.unit);
        const comparison = previous ? comparePlates(previous, next) : null;
        this.#plates.set(event.unit, next);
        return {plate: next, comparison};
      }
      case "deliver": {
        const plate = this.proof(event.unit);
        return this.#register.deliver(this.#inspection, this.#revision, plate, this.#blanking);
      }
      case "mark-blank": {
        const marker = this.#blanking.mark(this.#inspection, event.unit, event.para);
        return {marker};
      }
      case "clear-blank": {
        return {marker: this.#blanking.clear(event.unit)};
      }
      default:
        throw new Error("未知的工作台作业 " + event.type);
    }
  }

  execute(event) {
    const clean = structuredClone(event);
    const markerEvent = clean.type === "mark-blank" || clean.type === "clear-blank";
    if (clean.revision !== this.#revision && !markerEvent) {
      throw new Error("底稿版次已经变化，请按当前版次重新校对");
    }
    if (markerEvent && clean.revision !== undefined && clean.revision !== this.#revision) {
      throw new Error("底稿版次已经变化，请按当前版次重新标记");
    }
    const result = this.#perform(clean);
    this.#journal.push(clean);
    return result;
  }

  quick(type, args = {}) {
    const needsRevision = type !== "mark-blank" && type !== "clear-blank";
    return this.execute({...args, type, ...(needsRevision ? {revision: this.#revision} : {})});
  }

  snapshot() {
    return {
      format: "markup-desk/2",
      origin: this.#origin,
      blankMarkers: this.#blanking.snapshot(),
      events: structuredClone(this.#journal)
    };
  }

  static restore(snapshot) {
    if (!snapshot?.format || !Array.isArray(snapshot.events)) {
      throw new Error("工作台记录格式不符");
    }
    if (!["markup-desk/1", "markup-desk/2"].includes(snapshot.format)) {
      throw new Error("工作台记录版本不支持");
    }
    const desk = new Workspace(snapshot.origin.document, snapshot.origin.edition);
    if (snapshot.format === "markup-desk/2") {
      desk.#blanking = BlankingRegistry.restore(snapshot.blankMarkers);
    }
    for (const [index, event] of snapshot.events.entries()) {
      try {
        desk.execute(event);
      } catch (error) {
        throw new Error("第 " + (index + 1) + " 笔作业无法重建：" + error.message);
      }
    }
    return desk;
  }
}
