import type { PlatformId } from "@openstudy/core";

export interface PlatformBridgeConfig {
  id: PlatformId;
  loginUrl: string;
  requiresSchool: boolean;
  schoolInputSelector?: string;
  schoolConfirmSelector?: string;
  googleButtonSelector: string;
  microsoftButtonSelector: string;
  normalUserSelector: string;
  normalPassSelector: string;
  normalSubmitSelector: string;
  questionContainerSelector: string;
  answerInputSelector: string;
  submitAnswerSelector?: string;
}

const DEFAULT_GOOGLE_BTN =
  'button:has-text("Google"), a:has-text("Google"), [data-provider="google"]';
const DEFAULT_MICROSOFT_BTN =
  'button:has-text("Microsoft"), a:has-text("Microsoft"), [data-provider="microsoft"]';

export const PLATFORM_BRIDGE_CONFIGS: Record<PlatformId, PlatformBridgeConfig> = {
  maths: {
    id: "maths",
    loginUrl: "https://www.sparxmaths.uk/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i]',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question-content, form',
    answerInputSelector: 'textarea, input[type="text"], [contenteditable="true"]',
    submitAnswerSelector: 'button[type="submit"], button:has-text("Submit"), button:has-text("Check")'
  },
  reader: {
    id: "reader",
    loginUrl: "https://www.sparxreader.com/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i]',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question-content, form',
    answerInputSelector: 'textarea, input[type="text"], [contenteditable="true"]',
    submitAnswerSelector: 'button[type="submit"], button:has-text("Submit")'
  },
  science: {
    id: "science",
    loginUrl: "https://www.sparxscience.com/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i]',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question-content, form',
    answerInputSelector: 'textarea, input[type="text"], [contenteditable="true"]',
    submitAnswerSelector: 'button[type="submit"], button:has-text("Submit")'
  },
  languagenut: {
    id: "languagenut",
    loginUrl: "https://www.languagenut.com/en-gb/login/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="text"], input[type="email"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  bedrock: {
    id: "bedrock",
    loginUrl: "https://app.bedrocklearning.org/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="text"], input[type="email"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'textarea, input[type="text"]',
    submitAnswerSelector: 'button[type="submit"]'
  },
  educake: {
    id: "educake",
    loginUrl: "https://my.educake.co.uk/student-login",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="text"], input[type="email"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  century: {
    id: "century",
    loginUrl: "https://app.century.tech/login/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[type="email"], input[name="username"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'textarea, input[type="text"]',
    submitAnswerSelector: 'button[type="submit"]'
  },
  mathswatch: {
    id: "mathswatch",
    loginUrl: "https://vle.mathswatch.co.uk/vle/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  carousel: {
    id: "carousel",
    loginUrl: "https://app.carousel-learning.com/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[type="text"], input[type="email"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'textarea, input[type="text"]',
    submitAnswerSelector: 'button[type="submit"]'
  },
  drfrost: {
    id: "drfrost",
    loginUrl: "https://www.drfrost.org/login.php",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[type="email"], input[name="username"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  tassomai: {
    id: "tassomai",
    loginUrl: "https://app.tassomai.com/login",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[type="email"], input[name="username"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  sentencebuilders: {
    id: "sentencebuilders",
    loginUrl: "https://www.sentencebuilders.com/login",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'input[type="text"], textarea',
    submitAnswerSelector: 'button[type="submit"]'
  },
  activehub: {
    id: "activehub",
    loginUrl: "https://activehub.pearson.com/",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[type="email"], input[name="username"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    questionContainerSelector: '[data-question], .question, form',
    answerInputSelector: 'textarea, input[type="text"]',
    submitAnswerSelector: 'button[type="submit"]'
  }
};
