// Languages Mutter can WRITE in. Speech in is detected automatically (22 Indian
// languages plus English, mixed freely); this only sets the language of the text
// that gets typed. The code is sent to the server as `output`.
export const OUTPUT_LANGUAGES = [
  { code: "en", name: "English", native: "English", group: "Popular" },
  { code: "hinglish", name: "Hinglish", native: "Hinglish · Roman script", hint: "Hindi + English in Roman letters", group: "Popular" },
  { code: "hi", name: "Hindi", native: "हिन्दी", group: "Indian" },
  { code: "bn", name: "Bengali", native: "বাংলা", group: "Indian" },
  { code: "ta", name: "Tamil", native: "தமிழ்", group: "Indian" },
  { code: "te", name: "Telugu", native: "తెలుగు", group: "Indian" },
  { code: "mr", name: "Marathi", native: "मराठी", group: "Indian" },
  { code: "gu", name: "Gujarati", native: "ગુજરાતી", group: "Indian" },
  { code: "kn", name: "Kannada", native: "ಕನ್ನಡ", group: "Indian" },
  { code: "ml", name: "Malayalam", native: "മലയാളം", group: "Indian" },
  { code: "pa", name: "Punjabi", native: "ਪੰਜਾਬੀ", group: "Indian" },
  { code: "or", name: "Odia", native: "ଓଡ଼ିଆ", group: "Indian" },
  { code: "ur", name: "Urdu", native: "اردو", group: "Indian" },
  { code: "es", name: "Spanish", native: "Español", group: "World" },
  { code: "fr", name: "French", native: "Français", group: "World" },
  { code: "de", name: "German", native: "Deutsch", group: "World" },
  { code: "pt", name: "Portuguese", native: "Português", group: "World" },
  { code: "it", name: "Italian", native: "Italiano", group: "World" },
  { code: "ar", name: "Arabic", native: "العربية", group: "World" },
  { code: "ru", name: "Russian", native: "Русский", group: "World" },
  { code: "ja", name: "Japanese", native: "日本語", group: "World" },
  { code: "ko", name: "Korean", native: "한국어", group: "World" },
  { code: "zh", name: "Chinese", native: "中文", group: "World" },
  { code: "id", name: "Indonesian", native: "Bahasa Indonesia", group: "World" },
  { code: "tr", name: "Turkish", native: "Türkçe", group: "World" },
];

export const languageByCode = (code) =>
  OUTPUT_LANGUAGES.find((language) => language.code === code) || OUTPUT_LANGUAGES[0];

// Languages you can SPEAK (detected automatically by the speech model).
export const SPOKEN_LANGUAGES = [
  "English", "हिन्दी", "Hinglish", "বাংলা", "தமிழ்", "తెలుగు", "मराठी", "ગુજરાતી",
  "ಕನ್ನಡ", "മലയാളം", "ਪੰਜਾਬੀ", "ଓଡ଼ିଆ", "اردو", "অসমীয়া", "नेपाली", "कोंकणी",
];

export const PERSONAS = [
  {
    key: "Personal",
    title: "Personal",
    caption: "Texts to friends and family",
    apps: "WhatsApp · Messages · Telegram",
    example: "Hey, are you free for lunch tomorrow? Let's do 12 if that works!",
  },
  {
    key: "Work",
    title: "Work",
    caption: "Clear, professional chat",
    apps: "Slack · Teams",
    example: "If you're free, let's go over the results today. They look great.",
  },
  {
    key: "Email",
    title: "Email",
    caption: "Polished email, laid out for you",
    apps: "Gmail · Outlook",
    example: "Hi Alex,\n\nIt was great talking today. Looking forward to our next chat.",
  },
  {
    key: "Other",
    title: "Other",
    caption: "Notes, docs and everything else",
    apps: "Notes · Docs · ChatGPT",
    example: "So far I'm enjoying the new workout routine, especially after a full night of rest.",
  },
];
