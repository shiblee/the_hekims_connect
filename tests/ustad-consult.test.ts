import { test } from "node:test";
import assert from "node:assert/strict";
import { consultStep, questionId, MAX_QUESTIONS, type ConsultMarz } from "../src/lib/ustad-consult";

const marz = (key: string, complaints: string[], signs: [string, number, string[]?][], against: [string, number][] = [], extra: Partial<ConsultMarz> = {}): ConsultMarz => ({
  key, label: key, localName: null, category: null, reviewStatus: "draft", mizaj: [], sabab: [], investigations: [], dontMiss: [],
  appliesTo: { complaints },
  signs: signs.map(([text, weight, c]) => ({ text, weight, match: { complaints: c } })),
  against: against.map(([text, weight]) => ({ text, weight, match: {} })),
  ...extra,
});

const CAT = [
  marz("dyspepsia", ["indigestion", "gas"], [["Heaviness after meals", 3], ["Belching", 2, ["gas"]], ["White tongue coat", 3]], [["Fever", 2]],
    { dontMiss: [{ label: "Heart attack", why: "chest pain" }] }),
  marz("hyperacidity", ["indigestion", "heartburn"], [["Burning in the chest", 3], ["Worse with spicy food", 2], ["Heaviness after meals", 1]],
    [], { dontMiss: [{ label: "Heart attack", why: "chest pain" }, { label: "GI bleed", why: "black stool" }] }),
  marz("unrelated", ["knee_pain"], [["Swollen knee", 3]]),
];

test("only entries that apply to the chosen complaints are candidates", () => {
  const s = consultStep(CAT, { complaintKeys: ["indigestion"], answers: [] });
  assert.deepEqual(s.ranked.map((r) => r.key).sort(), ["dyspepsia", "hyperacidity"]);
  assert.ok(s.next, "asks a first question");
});

test("a sign the complaints already show is counted, not asked", () => {
  const s = consultStep(CAT, { complaintKeys: ["indigestion", "gas"], answers: [] });
  assert.notEqual(s.next?.id, questionId("Belching"));
  assert.ok(s.ranked.find((r) => r.key === "dyspepsia")!.supporting.includes("Belching"));
});

test("answers move the ranking and shared wording is one question", () => {
  const yesBurning = consultStep(CAT, { complaintKeys: ["indigestion"], answers: [{ id: questionId("Burning in the chest"), answer: "yes" }, { id: questionId("White tongue coat"), answer: "no" }] });
  assert.equal(yesBurning.ranked[0].key, "hyperacidity");
  const yesHeavy = consultStep(CAT, { complaintKeys: ["indigestion"], answers: [{ id: questionId("Heaviness after meals"), answer: "yes" }, { id: questionId("White tongue coat"), answer: "yes" }] });
  assert.equal(yesHeavy.ranked[0].key, "dyspepsia");
  assert.ok(yesHeavy.ranked.find((r) => r.key === "hyperacidity")!.supporting.includes("Heaviness after meals"));
});

test("an opposing sign answered yes counts against", () => {
  const s = consultStep(CAT, { complaintKeys: ["indigestion"], answers: [{ id: questionId("Fever"), answer: "yes" }] });
  assert.deepEqual(s.ranked.find((r) => r.key === "dyspepsia")!.opposing, ["Fever"]);
});

test("stops after the maximum questions and merges red flags without repeats", () => {
  const answers = ["Heaviness after meals", "White tongue coat", "Burning in the chest", "Worse with spicy food", "Fever", "x", "y"].map((t) => ({ id: questionId(t), answer: "unsure" as const }));
  const s = consultStep(CAT, { complaintKeys: ["indigestion"], answers: answers.slice(0, MAX_QUESTIONS) });
  assert.equal(s.next, null);
  assert.deepEqual(s.dontMiss.map((d) => d.label), ["Heart attack", "GI bleed"]);
});

test("no matching entry: no question, empty ranking", () => {
  const s = consultStep(CAT, { complaintKeys: ["toothache"], answers: [] });
  assert.equal(s.next, null);
  assert.equal(s.ranked.length, 0);
});
