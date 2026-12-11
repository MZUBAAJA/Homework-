import type { PlatformId } from "@openstudy/core";

export interface PlatformBridgeConfig {
  id: PlatformId;
  loginUrl: string;
  homeworkListUrl?: string;
  requiresSchool: boolean;
  schoolInputSelector?: string;
  schoolDropdownOptionSelector?: string;
  schoolConfirmSelector?: string;
  googleButtonSelector: string;
  microsoftButtonSelector: string;
  normalUserSelector: string;
  normalPassSelector: string;
  normalSubmitSelector: string;
  loggedInSelector?: string;
  homeworkTaskLinkSelector?: string;
  questionContainerSelector: string;
  answerInputSelector: string;
  optionButtonSelector?: string;
  submitAnswerSelector?: string;
  feedbackCorrectSelector?: string;
  feedbackIncorrectSelector?: string;
  bookworkCodeSelector?: string;
}

const DEFAULT_GOOGLE_BTN =
  'button:has-text("Google"), a:has-text("Google"), [data-provider="google"]';
const DEFAULT_MICROSOFT_BTN =
  'button:has-text("Microsoft"), a:has-text("Microsoft"), [data-provider="microsoft"]';

export const PLATFORM_BRIDGE_CONFIGS: Record<PlatformId, PlatformBridgeConfig> = {
  maths: {
    id: "maths",
    loginUrl: "https://www.sparxmaths.uk/student/",
    homeworkListUrl: "https://www.sparxmaths.uk/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i], input[aria-label*="school" i]',
    schoolDropdownOptionSelector: '[role="option"], [role="listbox"] li, .school-option, button[data-school-id]',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue"), button:has-text("Select")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    loggedInSelector: '[data-testid="homework-list"], .homework-package, a[href*="/package/"], a[href*="/task/"], button:has-text("Compulsory")',
    homeworkTaskLinkSelector: 'a[href*="/package/"]:not(:has-text("Completed")), a[href*="/task/"]:not(:has-text("Completed")), a[href*="/item/"]:not(:has-text("Completed")), [data-testid="task-item"]:not(.completed), .task-item:not(.completed), button:has-text("Start"):not(:disabled), button:has-text("Continue"):not(:disabled)',
    questionContainerSelector: '[data-question], [data-testid="question-container"], .question-content, .question-wrapper, [class*="Question"], form, main',
    answerInputSelector: 'input[data-testid="answer-input"], input[type="number"], input[inputmode="decimal"], textarea, input[type="text"], [contenteditable="true"]',
    optionButtonSelector: '[data-testid="choice-button"], [role="radio"], .option-button, button[data-option]',
    submitAnswerSelector: 'button[data-testid="submit-answer"], button[type="submit"], button:has-text("Submit"), button:has-text("Check")',
    feedbackCorrectSelector: '[data-testid="correct-banner"], .correct-feedback, :text("Correct!")',
    feedbackIncorrectSelector: '[data-testid="incorrect-banner"], .incorrect-feedback, :text("Try again"), :text("Incorrect")',
    bookworkCodeSelector: '[data-testid="bookwork-code"], .bookwork-code'
  },
  reader: {
    id: "reader",
    loginUrl: "https://www.sparxreader.com/student/",
    homeworkListUrl: "https://www.sparxreader.com/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i]',
    schoolDropdownOptionSelector: '[role="option"], [role="listbox"] li, .school-option',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    loggedInSelector: '[data-testid="reading-list"], .book-card, a[href*="/read/"], a[href*="/library"]',
    homeworkTaskLinkSelector: 'a[href*="/read/"]:not(:has-text("Completed")), .book-card button:not(:disabled), button:has-text("Read"):not(:disabled), button:has-text("Continue"):not(:disabled)',
    questionContainerSelector: '[data-question], [data-testid="question-container"], .question-content, [class*="Question"], form, main',
    answerInputSelector: 'textarea, input[type="text"], [contenteditable="true"]',
    optionButtonSelector: '[role="radio"], .option-button, [data-testid="choice-button"], button[data-option]',
    submitAnswerSelector: 'button[type="submit"], button:has-text("Submit"), button:has-text("Check")',
    feedbackCorrectSelector: '.correct-feedback, :text("Correct")',
    feedbackIncorrectSelector: '.incorrect-feedback, :text("Try again")'
  },
  science: {
    id: "science",
    loginUrl: "https://www.sparxscience.com/student/",
    homeworkListUrl: "https://www.sparxscience.com/student/",
    requiresSchool: true,
    schoolInputSelector: 'input[placeholder*="school" i], input[name*="school" i]',
    schoolDropdownOptionSelector: '[role="option"], [role="listbox"] li, .school-option',
    schoolConfirmSelector: 'button[type="submit"], button:has-text("Continue")',
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="username"], input[type="email"], input[type="text"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"]',
    loggedInSelector: '[data-testid="homework-list"], .homework-package, a[href*="/task/"], a[href*="/package/"]',
    homeworkTaskLinkSelector: 'a[href*="/package/"]:not(:has-text("Completed")), a[href*="/task/"]:not(:has-text("Completed")), .task-item:not(.completed), button:has-text("Start"):not(:disabled)',
    questionContainerSelector: '[data-question], [data-testid="question-container"], .question-content, [class*="Question"], form, main',
    answerInputSelector: 'textarea, input[type="text"], input[type="number"], [contenteditable="true"]',
    optionButtonSelector: '[role="radio"], .option-button, [data-testid="choice-button"], button[data-option]',
    submitAnswerSelector: 'button[type="submit"], button:has-text("Submit"), button:has-text("Check")',
    feedbackCorrectSelector: '.correct-feedback, :text("Correct")',
    feedbackIncorrectSelector: '.incorrect-feedback, :text("Try again")'
  },
  seneca: {
    id: "seneca",
    loginUrl: "https://app.senecalearning.com/login",
    homeworkListUrl: "https://app.senecalearning.com/dashboard/assignments",
    requiresSchool: false,
    googleButtonSelector: DEFAULT_GOOGLE_BTN,
    microsoftButtonSelector: DEFAULT_MICROSOFT_BTN,
    normalUserSelector: 'input[name="email"], input[type="email"], input[name="username"]',
    normalPassSelector: 'input[type="password"]',
    normalSubmitSelector: 'button[type="submit"], button:has-text("Log in")',
    loggedInSelector: '[data-testid="assignments-list"], a[href*="/assignment/"], a[href*="/classroom/"], button:has-text("Start learning")',
    homeworkTaskLinkSelector: 'a[href*="/assignment/"]:not(:has-text("Completed")), button:has-text("Start"):visible',
    questionContainerSelector: '[data-testid="question-container"], [data-question], .QuizQuestion, form',
    answerInputSelector: 'input[data-testid="answer-input"], input[type="text"], textarea, [contenteditable="true"]',
    optionButtonSelector: '[data-testid="choice-button"], [role="radio"], .seneca-choice, button[data-option]',
    submitAnswerSelector: 'button[data-testid="check-answer"], button:has-text("Check"), button:has-text("Continue"), button[type="submit"]',
    feedbackCorrectSelector: '[data-testid="correct-feedback"], .is-correct, :text("Correct")',
    feedbackIncorrectSelector: '[data-testid="incorrect-feedback"], .is-incorrect, :text("Incorrect")'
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
