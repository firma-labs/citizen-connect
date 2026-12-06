import type { ReaderOutput, ReasonerOutput } from "@/lib/types";
import type { DashboardStats } from "@/lib/dashboard";
import { AIError, type Briefer, type Briefing, type BriefingInput, type OnProgress, type PageImage, type Reader, type Reasoner, type UsageMeter } from "./types";

// Deterministic stand-in so the whole flow (capture → token → verify → WhatsApp)
// can be exercised on a phone without AI credentials. Returns a plausible
// Marathi wildlife-damage letter with one deliberately low-confidence field.
//
// A variant ("mock:b") is a second mock engine for trying the blind comparison
// without AI credentials: it reads the same letter a little differently (a
// misread village, a mobile number it claims to be sure of, another category
// and priority, its own wording of the summary), so the second tab has fields
// that match, fields that differ and a different summary to judge.
// "mock:fail" (or any "mock:fail…") is an engine that always fails, for trying what the screens do
// when one of two engines gives no reading.
// All report made-up usage figures, so the cost report has something to add up.

// MOCK_AI_FAST=1 skips the pauses that imitate a model at work (automated tests).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, process.env.MOCK_AI_FAST === "1" ? 0 : ms));

/**
 * Play back a finished result the way a streamed one arrives: string values
 * grow a few characters at a time, in key order, so the live reading view can
 * be seen without AI credentials. Takes about `totalMs`.
 */
async function playBack(result: Record<string, unknown>, onProgress: OnProgress, totalMs: number) {
  const steps: (() => void)[] = [];
  const out: Record<string, unknown> = {};
  const walk = (src: unknown, set: (v: unknown) => void) => {
    if (typeof src === "string") {
      const n = Math.max(1, Math.ceil(src.length / 40));
      for (let k = 1; k <= Math.ceil(src.length / n); k++) steps.push(() => set(src.slice(0, k * n)));
    } else if (Array.isArray(src)) {
      const arr: unknown[] = [];
      steps.push(() => set(arr));
      src.forEach((item, i) => walk(item, (v) => (arr[i] = v)));
    } else if (src && typeof src === "object") {
      const obj: Record<string, unknown> = {};
      steps.push(() => set(obj));
      for (const [k, v] of Object.entries(src)) walk(v, (x) => (obj[k] = x));
    } else steps.push(() => set(src));
  };
  for (const [k, v] of Object.entries(result)) walk(v, (x) => (out[k] = x));
  const every = Math.max(1, Math.floor(steps.length / (totalMs / 250)));
  for (let i = 0; i < steps.length; i++) {
    steps[i]();
    if (i % every === 0) {
      onProgress(structuredClone(out));
      await sleep(250);
    }
  }
  onProgress(structuredClone(out));
}

const mockId = (variant: string) => (variant ? `mock:${variant}` : "mock");

export class MockReader implements Reader {
  readonly id: string;
  constructor(private variant = "") {
    this.id = mockId(variant);
  }

  async read(pages: PageImage[], onProgress?: OnProgress, meter?: UsageMeter): Promise<ReaderOutput> {
    if (this.variant.startsWith("fail")) {
      await sleep(400);
      meter?.add({ stage: "reader", model: this.id, pages: pages.length }); // a failed call is billed too
      throw new AIError("Reader: the mock engine that always fails has failed", "upstream");
    }
    const result = this.result(pages);
    if (onProgress) await playBack(result as unknown as Record<string, unknown>, onProgress, 9000);
    else await sleep(2500);
    meter?.add({ stage: "reader", model: this.id, pages: pages.length, input_tokens: 1500 * pages.length, output_tokens: 900 });
    if (!this.variant) return result;
    return {
      ...result,
      fields: { ...result.fields, mobile: "९८२२०३४५६७", locality: "मानोर", signatories: ["सुरेश पाटील"] },
      confidence: { ...result.confidence, mobile: "high", locality: "high" },
      unclear: [],
    };
  }

  private result(pages: PageImage[]): ReaderOutput {
    return {
      language: "mr",
      pages: pages.map((p, i) => ({
        page_number: i + 1,
        page_type: i === 0 ? "letter" : "enclosure",
        transcription:
          i === 0
            ? "प्रति,\nमा. वनमंत्री महोदय,\nमहाराष्ट्र राज्य.\n\nविषय : बिबट्याच्या हल्ल्यात मृत झालेल्या गाईची नुकसान भरपाई मिळणेबाबत.\n\nमहोदय,\nमी सुरेश बाबुराव पाटील, रा. मनोर, ता. पालघर, जि. पालघर येथील रहिवासी आहे. दिनांक १२/१०/२०२६ रोजी रात्री बिबट्याने माझ्या गोठ्यातील गाईवर हल्ला करून तिला ठार केले. वन विभागाकडे दि. १५/१०/२०२६ रोजी अर्ज केला, परंतु अद्याप पंचनामा झालेला नाही.\nतरी कृपया नुकसान भरपाई मिळावी ही विनंती.\n\nआपला विश्वासू,\nसुरेश बा. पाटील\nमो. ९८२२०?४५६७"
            : "(सोबत: वन विभागाकडे केलेल्या अर्जाची प्रत, दि. १५/१०/२०२६)",
      })),
      fields: {
        applicant_name_original: "सुरेश बाबुराव पाटील",
        applicant_name_roman: "Suresh Baburao Patil",
        mobile: "९८२२०?४५६७",
        address: "मु. पो. मनोर, ता. पालघर, जि. पालघर",
        locality: "मनोर",
        taluka: "पालघर",
        district: "पालघर",
        letter_date: "2026-11-18",
        subject: "बिबट्याच्या हल्ल्यात मृत झालेल्या गाईची नुकसान भरपाई मिळणेबाबत",
        prior_follow_ups: ["वन विभागाकडे अर्ज, दि. १५/१०/२०२६"],
        attachments: pages.length > 1 ? ["वन विभागाकडे केलेल्या अर्जाची प्रत"] : [],
        signatories: ["सुरेश बा. पाटील"],
      },
      confidence: {
        applicant_name: "high",
        mobile: "low",
        address: "high",
        locality: "medium",
        taluka: "high",
        district: "high",
        letter_date: "medium",
        subject: "high",
      },
      unclear: [{ page_number: 1, field: "mobile", text: "९८२२०?४५६७" }],
    };
  }
}

export class MockReasoner implements Reasoner {
  readonly id: string;
  constructor(private variant = "") {
    this.id = mockId(variant);
  }

  async reason(_input: ReaderOutput, onProgress?: OnProgress, meter?: UsageMeter): Promise<ReasonerOutput> {
    const result = this.result();
    if (onProgress) await playBack(result as unknown as Record<string, unknown>, onProgress, 3000);
    else await sleep(800);
    meter?.add({ stage: "reasoner", model: this.id, input_tokens: 1200, output_tokens: 350 });
    if (!this.variant) return result;
    return {
      ...result,
      summary_en:
        "A resident of Manor in Palghar says a leopard killed his cow in October 2026 and asks for compensation. He wrote to the Forest Department earlier; the panchnama is still pending.",
      summary_local:
        "पालघर तालुक्यातील मनोर येथील रहिवाशाच्या गाईचा ऑक्टोबर २०२६ मध्ये बिबट्याच्या हल्ल्यात मृत्यू झाला. वन विभागाकडे आधी अर्ज केला आहे; पंचनामा अद्याप बाकी आहे. नुकसान भरपाईची विनंती.",
      secondary_departments: ["REV"],
      priority: "normal",
      priority_reason: "A routine compensation request.",
    };
  }

  private result(): ReasonerOutput {
    return {
      summary_en:
        "Suresh Baburao Patil of Manor, Palghar taluka, reports that a leopard killed his cow on 12 Oct 2026. He applied to the Forest Department on 15 Oct but no panchnama has been done yet. He requests wildlife-damage compensation.",
      summary_local:
        "मनोर, ता. पालघर येथील सुरेश बाबुराव पाटील यांच्या गाईचा दि. १२/१०/२०२६ रोजी बिबट्याच्या हल्ल्यात मृत्यू झाला. १५/१०/२०२६ रोजी वन विभागाकडे अर्ज करूनही पंचनामा झालेला नाही. नुकसान भरपाईची मागणी.",
      category: "wildlife_damage",
      department: "FOR",
      secondary_departments: [],
      priority: "high",
      priority_reason: "Loss of livelihood (cattle) and an earlier application with no response.",
      confidence: { category: "high", department: "high" },
    };
  }
}

/** Template briefing from the figures, for running without an AI key. */
export class MockBriefer implements Briefer {
  readonly id: string;
  constructor(private variant = "") {
    this.id = mockId(variant);
  }

  async brief({ stats, attention }: BriefingInput, meter?: UsageMeter): Promise<Briefing> {
    await sleep(600);
    if (this.variant.startsWith("fail")) throw new AIError("Briefing: the mock engine that always fails has failed", "upstream");
    meter?.add({ stage: "briefer", model: this.id, input_tokens: 800, output_tokens: 400 });
    const s = stats as DashboardStats;
    if (this.variant) {
      return {
        en: [`• Received ${s.received}, resolved ${s.resolved}, still open ${s.open}.`, `• ${s.overdue} are overdue.`, `• Suggestion: review the overdue ones first.`].join("\n"),
        mr: [`• आलेले ${s.received}, निकाली ${s.resolved}, प्रलंबित ${s.open}.`, `• ${s.overdue} अर्जांची मुदत उलटली आहे.`, `• सूचना: मुदत उलटलेले अर्ज आधी पाहावेत.`].join("\n"),
      };
    }
    const lag = s.departments.filter((d) => d.overdue > 0).slice(0, 3).map((d) => `${d.code} (${d.overdue})`).join(", ") || "none";
    const items = attention.slice(0, 3).map((a) => `${a.token} · ${a.department}`).join("; ") || "none";
    return {
      en: [
        `• ${s.received} applications received; ${s.resolved} resolved (${s.resolved_pct}% of those routed).`,
        `• ${s.open} open, of which ${s.overdue} are past the department's response time.`,
        `• Departments with overdue applications: ${lag}.`,
        `• Needs attention: ${items}.`,
        `• Suggestion: ask lagging departments for a status note before the next Darbar.`,
      ].join("\n"),
      mr: [
        `• एकूण ${s.received} अर्ज आले; त्यांपैकी ${s.resolved} निकाली (पाठवलेल्यांपैकी ${s.resolved_pct}%).`,
        `• ${s.open} अर्ज प्रलंबित, त्यांपैकी ${s.overdue} मुदत उलटून गेलेले.`,
        `• मुदत उलटलेले अर्ज असलेले विभाग: ${lag}.`,
        `• लक्ष देण्याजोगे: ${items}.`,
        `• सूचना: पुढील दरबारापूर्वी मागे असलेल्या विभागांकडून स्थिती अहवाल मागवावा.`,
      ].join("\n"),
    };
  }
}

