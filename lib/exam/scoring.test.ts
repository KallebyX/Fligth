import { describe, it, expect } from "vitest";
import { scoreExam, hasCompleteExamShape, isExamQuestionIds, matchesExamQuestionIds, hasExpectedExamSubjects, isValidExamAnswers, type ExamQuestion } from "./scoring";

function makeQs(): ExamQuestion[] {
  const subs = ["regulamentos", "meteorologia", "navegacao", "teoria-voo", "conhecimentos-tecnicos"];
  const all: ExamQuestion[] = [];
  let id = 1;
  for (const s of subs) {
    for (let i = 0; i < 20; i++) {
      all.push({ id: id++, subject_slug: s, correct: "A" });
    }
  }
  return all;
}

describe("scoreExam", () => {
  it("100% correct passes", () => {
    const qs = makeQs();
    const answers = Object.fromEntries(qs.map((q) => [q.id, "A" as const]));
    const r = scoreExam(answers, qs);
    expect(r.passed).toBe(true);
    expect(r.total_correct).toBe(100);
    for (const sub of Object.values(r.by_subject)) {
      expect(sub.pct).toBe(100);
    }
  });

  it("70% in every subject passes", () => {
    const qs = makeQs();
    const answers: Record<number, "A" | "B" | "C" | "D"> = {};
    // First 14 of each 20 correct
    for (let i = 0; i < qs.length; i++) {
      answers[qs[i].id] = i % 20 < 14 ? "A" : "B";
    }
    const r = scoreExam(answers, qs);
    expect(r.passed).toBe(true);
    for (const sub of Object.values(r.by_subject)) {
      expect(sub.pct).toBe(70);
    }
  });

  it("below 70% in one subject fails the whole mock exam", () => {
    const qs = makeQs();
    const answers: Record<number, "A" | "B" | "C" | "D"> = {};
    for (let i = 0; i < qs.length; i++) {
      // First subject (regulamentos): only 13/20 correct
      if (qs[i].subject_slug === "regulamentos") {
        answers[qs[i].id] = i % 20 < 13 ? "A" : "B";
      } else {
        answers[qs[i].id] = "A";
      }
    }
    const r = scoreExam(answers, qs);
    expect(r.passed).toBe(false);
    expect(r.by_subject.regulamentos.passed).toBe(false);
    expect(r.by_subject.meteorologia.passed).toBe(true);
  });
});

describe("configured complete mock exam", () => {
  const allCorrect = (qs: ExamQuestion[]) => Object.fromEntries(qs.map(q => [q.id, "A" as const]));
  it("does not pass a truncated or single-subject attempt", () => {
    for (const qs of [makeQs().slice(0, 1), makeQs().slice(0, 20), makeQs().slice(0, 99)]) {
      expect(hasCompleteExamShape(qs)).toBe(false);
      expect(scoreExam(allCorrect(qs), qs).passed).toBe(false);
    }
  });
  it("rejects duplicate ids, incorrect distribution and unknown subjects", () => {
    const qs = makeQs();
    expect(hasCompleteExamShape(qs.map((q,i)=> i===99 ? {...q,id:qs[0].id}:q))).toBe(false);
    expect(hasCompleteExamShape(qs.map((q,i)=> i===99 ? {...q,subject_slug:qs[0].subject_slug}:q))).toBe(false);
    expect(hasCompleteExamShape(qs.map((q,i)=> i===99 ? {...q,subject_slug:"unknown"}:q))).toBe(false);
    expect(hasExpectedExamSubjects([{slug:"regulamentos"}])).toBe(false);
  });
  it("requires exact persisted ids independent of order", () => {
    const qs = makeQs(), ids = qs.map(q=>q.id);
    expect(isExamQuestionIds(ids)).toBe(true);
    expect(matchesExamQuestionIds(qs.slice().reverse(),ids)).toBe(true);
    expect(matchesExamQuestionIds(qs,ids.slice(1))).toBe(false);
    expect(matchesExamQuestionIds(qs,ids.map((id,i)=>i===99?101:id))).toBe(false);
    expect(isExamQuestionIds(ids.map((id,i)=>i===99?0:id))).toBe(false);
  });
  it("rejects unknown ids and invalid answer payloads, while allowing omissions", () => {
    const ids = makeQs().map(q=>q.id);
    expect(isValidExamAnswers({1:"A",2:null},ids)).toBe(true);
    expect(isValidExamAnswers({},ids)).toBe(true);
    expect(isValidExamAnswers({101:"A"},ids)).toBe(false);
    expect(isValidExamAnswers({1:"E"},ids)).toBe(false);
    expect(isValidExamAnswers(null,ids)).toBe(false);
  });
  it("keeps unanswered questions in the denominator", () => {
    const qs = makeQs(), answers = allCorrect(qs);
    for(const q of qs.slice(0,7)) delete answers[q.id];
    const result=scoreExam(answers,qs);
    expect(result.passed).toBe(false);
    expect(result.by_subject.regulamentos.total).toBe(20);
    expect(result.by_subject.regulamentos.correct).toBe(13);
  });
});
