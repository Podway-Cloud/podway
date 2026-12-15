// The /business hero's owner-approved agreements (landing-agreement spec). Client-safe: data only.

export interface Agreement {
  title: string;
  job: string;
  how_it_works: string;
  needs: string;
  questions: [string, string];
  fit: "good" | "partial" | "no";
}

export interface Preset {
  pill: string;
  prompt: string;
  agreement: Agreement;
}

/** Owner-approved 2026-10-27; "the AI", never a bare "it", for the employee (owner 2026-11-02). Edit only with the owner's OK: these are shown word for word. */
export const PRESETS: Preset[] = [
  {
    pill: "Chase late invoices",
    prompt: "Chase the customers who pay late, and tell me every Monday who still owes.",
    agreement: {
      title: "Collections assistant",
      job: "Your AI employee keeps track of the invoices your customers have not paid yet, and reminds them politely.",
      how_it_works:
        "Every weekday morning the AI checks your list of unpaid invoices. When one is more than 14 days late, the AI writes a friendly reminder to that customer. You see every reminder first, and nothing is sent until you say yes. Every Monday the AI tells you who still owes you money.",
      needs: "Your list of invoices (a spreadsheet is fine) and the email address the reminders should come from.",
      questions: ["Where do you keep your invoices today?", "Which email address should the reminders come from?"],
      fit: "good",
    },
  },
  {
    pill: "Answer reviews",
    prompt: "Answer our new Google reviews the same day, in a warm tone.",
    agreement: {
      title: "Reviews assistant",
      job: "Your AI employee replies to your new Google reviews the same day.",
      how_it_works:
        "Twice a day the AI checks for new reviews and writes a short, warm reply to each one in your style. When a customer is unhappy, the AI writes a calm reply and tells you about it. You approve every reply before it is posted.",
      needs: "Access to your Google Business profile.",
      questions: ["Which Google Business profile should the AI look after?", "Can you share two replies you wrote that sound like you?"],
      fit: "good",
    },
  },
  {
    pill: "Write the Monday report",
    prompt: "Every Monday, one page with last week's sales, refunds and ad spend.",
    agreement: {
      title: "Weekly report writer",
      job: "Your AI employee writes a one-page report on how last week went, so you do not have to.",
      how_it_works:
        "Every Sunday night the AI collects last week's sales, refunds and advertising costs. On Monday at 8 am you get one page that says what went up, what went down, and why. The AI only reads your numbers and never changes anything.",
      needs: "Read-only access to your sales system and your advertising accounts.",
      questions: ["Which system do you use for sales?", "Where do you run your ads?"],
      fit: "good",
    },
  },
  {
    pill: "Reply to new leads",
    prompt: "Answer new website enquiries within the hour. Tell me about the big ones.",
    agreement: {
      title: "Front-desk assistant",
      job: "Your AI employee answers new enquiries from your website within the hour.",
      how_it_works:
        "Whenever someone fills in the form on your website, the AI writes a friendly reply using your price list and your answers to common questions. You see each reply first and approve it before it is sent. When an enquiry looks like a big order, the AI tells you on your phone straight away.",
      needs: "Access to the inbox where your website enquiries arrive, and your price list or common answers.",
      questions: ["Where do your website enquiries arrive today?", "What makes an enquiry a big one for you?"],
      fit: "good",
    },
  },
  {
    pill: "Watch competitors",
    prompt: "Watch my competitors and tell me when their prices or products change.",
    agreement: {
      title: "Competitor watcher",
      job: "Your AI employee keeps an eye on your competitors and tells you when something important changes.",
      how_it_works:
        "Every morning the AI looks at the public websites of the competitors you choose. When a price changes or a new product appears, the AI sends you a short note saying what changed. The AI only reads public pages and never logs in anywhere.",
      needs: "The names or web addresses of the competitors you want the AI to watch.",
      questions: ["Which competitors should the AI watch?", "Which changes matter most to you, prices or new products?"],
      fit: "good",
    },
  },
  {
    pill: "Connect our form to a sheet",
    prompt: "Send every new entry from our website form into a spreadsheet.",
    agreement: {
      title: "Form-to-spreadsheet assistant",
      job: "Your AI employee connects your website form to a spreadsheet, so every new entry is saved there by itself.",
      how_it_works:
        "The AI builds the connection step by step on its own computer. Before anything goes live, the AI sends a test entry and shows you the result. After that, every new form entry appears as a new row in your spreadsheet.",
      needs: "Access to your website form and the spreadsheet you want the entries in.",
      questions: ["Which tool runs your website form?", "Which spreadsheet should the entries go to?"],
      fit: "good",
    },
  },
];
