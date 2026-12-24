"""Home's rotating words, served to the iPhone app (GET /api/home/words, routes/phone_chats_routes.py) so both apps
draw from one list. The desktop's copy is static/js/homeWords.js (no build step, so it cannot import this file);
scripts/test_phone_chats_routes.py fails when the two lists differ, so change both together.

"{greeting}" stands for the time of day's greeting (GREETINGS, by the hour the period starts)."""

HOME_HEADINGS = [
    'What should we work on?',
    '{greeting}',
    'Where were we?',
    'Ready when you are',
    "What's the plan?",
    'Back at it',
    "Let's make something",
    'What are we shipping today?',
    'The workshop is open',
    'Your wish, my backlog',
    'Fresh page, big ideas',
    'Coffee first, or straight to it?',
    'Suit up',
    "Let's break something, then fix it",
    'Somewhere, a deadline trembles',
    'Good to see you',
]

HOME_PLACEHOLDERS = [
    'Ask, build, or describe a change…',
    'Create anything you want',
    "Wake up, daddy's home",
    'What are we building today?',
    "Describe it. I'll make it.",
    'Go on, make it weird',
    'Your move, boss',
    'Ask me anything. Within reason. Mostly.',
    "I read the docs so you don't have to",
    "One more feature can't hurt, right?",
    'Ship it before the coffee gets cold',
    "Tell me what to fix, I'll pretend it was easy",
    'Draft it, design it, debug it',
    'No meetings. Just results.',
    'Plans, code, emails, chaos: I take all kinds',
    'Say the word',
    "Start with a sentence, I'll handle the rest",
    "Let's make the boring part disappear",
]

# (from hour, words): the greeting from that hour of the person's own day until the next entry's hour.
GREETINGS = [(0, "Up late?"), (5, "Good morning"), (12, "Good afternoon"), (18, "Good evening")]
