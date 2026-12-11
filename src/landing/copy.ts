/**
 * Every word of the landing page, in one place: the page renders it, the structured data
 * quotes it, and the tests hold each claim to what the code does. `sync` is the build's
 * `__PRUNE_SYNC__`: a build without sync makes no promise about it.
 */
export interface Card {
  title: string;
  body: string;
}

/** A privacy fact, with the small picture beside it. */
export interface Fact extends Card {
  icon: "screen" | "lock" | "key" | "merge" | "file";
}

export interface Faq {
  q: string;
  a: string;
}

export interface LandingCopy {
  title: string;
  description: string;
  hero: { chip: string; headline: string; sub: string; call: string; how: string; notes: string[] };
  get: { heading: string; cards: Card[] };
  steps: { heading: string; cards: Card[] };
  more: { heading: string; cards: Card[] };
  privacy: {
    heading: string;
    facts: Fact[];
    /** The plain card beside its encrypted form: only where there is a server to show. */
    picture: { see: string; arrow: string; stores: string } | null;
  };
  open: { heading: string; body: string; call: string };
  faq: { heading: string; items: Faq[] };
  closing: { heading: string; call: string; note: string };
}

const CALL = "Open your board";
const HERO =
  "Put everything on your plate on one calm board and move it across: Todo, Doing, Done.";
const ABOUT = "A free personal kanban board in your browser. No account, no ads, open source.";

export function landing(sync: boolean): LandingCopy {
  return {
    title: "Free personal kanban board, no sign-up · prune",
    description: sync
      ? `${ABOUT} Tasks stay on your device unless you turn on end-to-end encrypted sync.`
      : `${ABOUT} Your tasks stay on your device.`,
    hero: {
      chip: "Free personal kanban board",
      headline: "Know what to do next.",
      sub: sync
        ? `${HERO} No account and nothing to install. Your tasks stay in your browser unless you turn on encrypted sync.`
        : `${HERO} No account, nothing to install, and your tasks stay in your browser.`,
      call: CALL,
      how: "See how it works",
      notes: ["Free and open source", "No sign-up"],
    },
    get: {
      heading: "A short list and a clear head.",
      cards: [
        {
          title: "Get it out of your head",
          body: "Type it, press Enter. It is on the board now, so you can stop carrying it.",
        },
        {
          title: "See what comes first",
          body: "Give a task a priority and the board sorts itself. Due dates flag what can't wait, and the board reminds you once a day when you open it.",
        },
        {
          title: "Watch it get done",
          body: "Finished tasks stay in sight, and the board counts your week. Hide them when you want a clean slate.",
        },
      ],
    },
    steps: {
      heading: "Start in the time it takes to read this.",
      cards: [
        {
          title: "1. Open the board",
          body: "No sign-up, no email, no install. It opens in this browser.",
        },
        {
          title: "2. Type what needs doing",
          body: "One line per task. Add a priority or a due date if it matters.",
        },
        {
          title: "3. Move it to Done",
          body: "Drag the card or use its menu. Todo, Doing, Done: that is the whole method.",
        },
      ],
    },
    more: {
      heading: "The small things are there too.",
      cards: [
        {
          title: "Projects",
          body: "Keep work, home and errands apart. Every task sits in one project, and one view shows them all.",
        },
        {
          title: "Notes",
          body: "A task can hold notes for the details: the phone number, the link, the next step.",
        },
        {
          title: "Keys",
          body: "Press n to start a task from anywhere on the board. Begin the line with p1 and the priority is set as you type.",
        },
        {
          title: "Undo",
          body: "Delete the wrong task and Undo brings it back, for the next few seconds.",
        },
        {
          title: "Reminders on your desktop",
          body: "Turn on Remind me in the Data menu and the once-a-day reminder also shows as a desktop notification. It needs the board open in a tab.",
        },
        {
          title: "Light and dark",
          body: "prune follows the light or dark setting of your device.",
        },
      ],
    },
    privacy: {
      heading: "Write what you like. We can't read it.",
      facts: sync
        ? [
            {
              icon: "screen",
              title: "It stays in your browser",
              body: "Until you turn on sync, nothing you type is sent anywhere.",
            },
            {
              icon: "lock",
              title: "Phone and laptop, one board",
              body: "Sync is end-to-end encrypted. The server keeps your board and cannot read it.",
            },
            {
              icon: "key",
              title: "No account to break into",
              body: "No email, no password. A Recovery Kit you keep is the only key.",
            },
            {
              icon: "merge",
              title: "Your devices agree",
              body: "Change different tasks on two devices and both changes are kept. Change the same task on both and the newer edit wins.",
            },
          ]
        : [
            {
              icon: "screen",
              title: "It stays in your browser",
              body: "Nothing you type is sent anywhere.",
            },
            {
              icon: "key",
              title: "No account to break into",
              body: "No email, no password, no sign-up.",
            },
            {
              icon: "file",
              title: "Take it with you",
              body: "Export your board as one file and import it in another browser.",
            },
          ],
      picture: sync
        ? {
            see: "What you see",
            arrow: "encrypted in your browser",
            stores: "What the server stores",
          }
        : null,
    },
    open: {
      heading: "Don't take our word for it.",
      body: "prune is open source under the AGPL-3.0. Read the code, or run your own copy with one command. Your board leaves with you as one file whenever you like.",
      call: "Read the source on GitHub",
    },
    faq: {
      heading: "Questions",
      items: [
        {
          q: "Is prune really free?",
          a: "Yes. There is no paid plan, no trial and no ads. The code is open source.",
        },
        {
          q: "Do I need an account?",
          a: sync
            ? "No. Open the board and start typing. Sync does not need one either."
            : "No. Open the board and start typing.",
        },
        {
          q: "Where are my tasks stored, and can I lose them?",
          a: `In your browser, on this device. Clearing site data deletes them, and Safari does that by itself after seven days without a visit. Export a copy from the Data menu${sync ? ", or turn on sync" : ""}.`,
        },
        {
          q: "Can you read my tasks?",
          a: sync
            ? "No. Without sync they never reach us. With sync they are encrypted in your browser first."
            : "No. They never leave your browser.",
        },
        {
          q: "Can I use it on my phone and my laptop?",
          a: sync
            ? "Yes. Turn on sync on one device and enter your Recovery Kit on the other."
            : "Yes. Export your board on one and import it on the other.",
        },
        {
          q: "Is prune a Trello alternative?",
          a: "For one person's tasks, yes. It has no teams, comments or assignments, on purpose.",
        },
        { q: "Can I host it myself?", a: "Yes, with one Docker command." },
      ],
    },
    closing: {
      heading: "Your board is one click away.",
      call: CALL,
      note: "No account. Nothing to install.",
    },
  };
}
