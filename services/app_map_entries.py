"""The hand-written half of the app map (services/app_map.py): one short line for each area and feature that says what it is for,
the words people use for it, and which tools belong to it.

Everything that can be read from the app is not written here: the settings and their pages, which tools a caller has, the added
tabs, what is on. scripts/test_app_map.py fails when a page of the app, a prebuilt tab or a tool has no entry, so a new one
cannot be forgotten. The app's name is never written out: say APP_NAME.
"""
from dataclasses import dataclass

from core.app_name import APP_NAME


@dataclass(frozen=True)
class Entry:
    id: str
    label: str
    place: str                 # how a person gets there, from the sidebar or Settings
    route: str                 # its address in the app, "" when it has none
    what: str                  # what it is for, in one short sentence
    words: str = ""            # what people call it, phrases separated by ";"
    tools: tuple = ()          # its tools: names, or a start with "*"
    needs: tuple = ()          # what must be on (services/app_map.py NEEDS)
    pages: tuple = ()          # the page ids of the UI this entry stands for (static/js/routes.js BUILT_IN)
    settings: tuple = ()       # Settings pages that hold its settings
    area: str = ""             # its words in the always-there block, "" for a feature inside an area


ENTRIES = (
    Entry("home", "Home", "Home in the sidebar", "/", "Start a new chat, and see today at a glance.",
          "start page;new chat;front page;dashboard;overview;today;first screen", ("open_page", "look_in_app"), pages=("home", "mobileLaunch"), settings=("layout",),
          area="start a chat, today"),
    Entry("chats", "Chats", "Chats in the sidebar", "/chats", "Every chat, newest first, with search, archive and Recently deleted.",
          "sessions;session;conversations;conversation;threads;history;old chats;past chats;my chats;chat list;archive;archived chats;deleted chats;find a chat",
          ("search_sessions", "start_chat", "message_chat", "archive_chats", "kip_list_chats", "kip_read_chat", "kip_prompt_chat", "fd_find_chat", "change_chat",
           "read_tool_result", "ask_user"), pages=("chat",), area="every chat, and projects"),
    Entry("projects", "Projects", "Chats in the sidebar, then Projects", "/chats", "Chats that belong together, with their own files, instructions and folder.",
          "project;project folder;group chats;workspace;client folder;file chats", ("file_chats", "change_project")),
    Entry("kip", "Kip", "Kip in the sidebar", "/kip", "The assistant who can act in the whole app: reads and writes chats, changes settings, hands work to bots, watches mail and calendar.",
          "assistant;main assistant;front desk;personal assistant;round table;kips page;morning note;what needs me",
          ("fd_*", "kip_task_status"), pages=("kip",), area="the assistant who can act everywhere"),
    Entry("bots", "Bots", "Bots in the sidebar", "/bots", "Helpers with their own job, memory, tools and chats. Make one, edit one, or put several in a team.",
          "agents;agent;bot;assistants;helpers;team;make a bot;create a bot;new bot;bot team;roster;archived bots;bot templates",
          ("create_bot", "update_bot", "manage_bots", "draft_bot_team", "kip_change_bot", "hand_to_agent", "agent_*", "coordinate_bots", "list_peers", "assignment_status",
           "propose_team_*", "search_team_memory", "propose_bot_deletion", "list_team_setup", "request_help", "read_incidents", "retry_thread",
           "close_thread", "recall_*", "query_tool_result", "notebook_*", "fill_login"),
          pages=("botsHome", "botsShell", "botsMake", "botsMakeDefaults", "botsArchived", "botsTemplates", "botsSettings", "botsTeamMap", "swarm", "agents"),
          settings=("bots", "bot-usage"), area="helpers with their own job, teams, rooms, routines"),
    Entry("rooms", "Rooms", "Bots in the sidebar, then a room", "/bots", "One chat where several bots and you talk together.",
          "room;group chat;group;bots together;team chat;new room", ("create_room", "manage_room", "post_to_room", "list_room_targets"), pages=("botsNewRoom", "botsRoom")),
    Entry("routines", "Routines", "Bots in the sidebar, then Automations", "/bots/automations", "Work a bot does by itself, at a time or when something happens.",
          "routine;trigger;triggers;schedule a bot;every morning;bot automation;automatically;when a mail arrives",
          ("schedule_routine", "manage_routine", "create_trigger", "manage_trigger", "trigger_info"), pages=("botsAutomations",)),
    Entry("inbox", "Inbox", "Bots in the sidebar, then Inbox", "/bots/inbox", "Questions and approvals from bots and tasks that wait for you.",
          "approvals;approve;waiting for me;pending;requests;permission requests;allow or deny", pages=("botsInbox",)),
    Entry("notes", "Notes", "Notes in the sidebar", "/notes", "To-dos, reminders and priorities, with due dates.",
          "note;to do;to dos;todo;todos;to do list;reminder;reminders;remind me;priorities;checklist;shopping list", ("list_notes", "create_note", "update_note", "delete_note"),
          pages=("notes",), area="to-dos and reminders"),
    Entry("library", "Library", "Library in the sidebar", "/library", "Everything saved or made: documents, files, the vault, small apps and designs.",
          "documents;document;files;file;my files;docs;saved files;attachments;uploads;downloads;things you made",
          ("list_documents", "read_document", "save_generated_file", "save_generated_image"), pages=("library",),
          area="documents, files, the vault, small apps, designs"),
    Entry("vault", "Vault", "Library in the sidebar, then Vault", "/library/vault", f"The folder of notes {APP_NAME} reads and writes as its memory.",
          "vault;my vault;memory;second brain;obsidian;knowledge base;notes folder;markdown notes;where are my notes kept;long term memory",
          ("search_vault", "read_vault_file", "write_vault_note"), settings=("vault",)),
    Entry("makes", "Makes", "Library in the sidebar, then Makes", "/library/makes", "Small apps, pages and documents a chat built, ready to open and change.",
          "make;mini app;small app;app you built;artifact;artifacts;build me an app;web page;interactive page", ("make_*", "show_html", "update_html")),
    Entry("designs", "Designs", "Library in the sidebar, then Makes", "/library/designs", "The Design canvas: screens, posters, slides, documents, logos and pictures.",
          "design;design canvas;slides;presentation;deck;poster;logo;mockup;pdf;picture;pictures;image;images;draw;illustration;photo;generate an image",
          ("design_*", "creative_direction", "ui_design", "image_*"), pages=("design",), settings=("images",)),
    Entry("calendar", "Calendar", "Calendar in the sidebar", "/calendar", "Your events and due notes, by day, week and month.",
          "events;event;appointments;meeting;meetings;schedule;agenda;my day;my week;google calendar;outlook calendar",
          ("list_upcoming_events", "create_event", "update_event", "delete_event", "google_calendar", "microsoft_calendar"), pages=("calendar",),
          settings=("connections",), area="events"),
    Entry("email", "Email", "Email in the sidebar", "/email", "Read, write, sort and schedule mail from your own accounts.",
          "mail;mails;e mail;inbox mail;gmail;outlook;my inbox;send an email;draft;drafts;newsletter;filters;scheduled mail;batch mail;unread",
          ("list_email*", "read_email*", "draft_email", "organize_email", "send_email*", "schedule_email", "cancel_email_batch", "manage_email_filter",
           "email_delivery_check", "defer_contact", "queue_send", "queue_text", "list_send_queue"), ("email",), pages=("email",), settings=("connections", "safety"),
          area="read, write, schedule"),
    Entry("automations", "Automations", "Automations in the sidebar", "/automations", f"Jobs {APP_NAME} runs by itself, once or on a schedule, and what each run produced.",
          "tasks;task;scheduled tasks;scheduled task;automation;automate;jobs;job;cron;every day;recurring;board;cards;goals;run history",
          ("list_tasks", "create_task", "update_task", "delete_task", "list_task_runs", "run_task", "automation_status", "task_message_me"), pages=("tasks",),
          area="scheduled and repeating jobs"),
    Entry("tool-store", "Tool Store", "Tool Store in the sidebar", "/tool-store", "Add tabs, skills and optional tools, or make your own tab with a model.",
          "store;add a tab;new tab;custom tab;my own tab;extensions;plugins;add ons;addons;install;marketplace", pages=("tool-store",),
          area="add tabs, skills and tools"),
    Entry("cookbook", "Cookbook", "Cookbook in the sidebar", "/cookbook", "Models that run on this computer: see what fits, download, start and stop them.",
          "local models;local model;ollama;offline model;run a model here;download a model;free model;graphics card", pages=("cookbook",),
          area="models that run on this computer"),
    Entry("forge", "Forge", "Forge in All tabs at the bottom of the sidebar", "/forge", "Code projects: a model edits the files, with Git, a terminal, tests and a live preview.",
          "code;coding;programming;repository;repo;git;github project;terminal;developer;software;build an app;website project",
          ("forge_app_logs", "run_shell", "run_code", "list_repo_directory", "read_repo_file", "write_repo_file", "fd_forge_*"), ("machine",),
          pages=("forgeHome", "forgeShell", "forgeSession"), settings=("forge",), area="code projects"),
    Entry("browse", "Browse", "Browse in All tabs at the bottom of the sidebar", "/browse", "A web browser inside the desktop app, with a chat beside the page.",
          "browser;web browser;internet;web pages;websites;bookmarks;open a website", needs=("desktop",), pages=("browse",), area="a web browser"),
    Entry("settings", "Settings", "Settings at the bottom of the sidebar", "/settings", f"How {APP_NAME} looks, sounds, notifies, connects and what it may do. A chat can change most of it when asked.",
          "setting;options;preferences;configuration;configure;settings page", ("find_settings", "change_setting", "kip_read_settings", "kip_change_setting"),
          pages=("settings",), area="models, connectors, voice, look, notifications, phone, safety, accounts"),
    # Features inside those areas.
    Entry("calls", "Calls", "the call button beside the message box, in any chat, with Kip or with a bot", "", "Talk out loud with a model, Kip or a bot, and read the transcript afterwards.",
          "call;voice call;talk;speak;voice chat;voice mode;phone me;call me;ring me;voice;captions;voice message;share my screen;screen sharing;show you my screen",
          ("ring_me", "ask_me_by_call", "notify_me_by_call", "dial_someone", "voice_note"), settings=("bot-voice", "speech", "phone")),
    Entry("dictation", "Dictate", "the microphone beside the message box", "", "Say a message instead of typing it.",
          "dictate;dictation;microphone;mic;speech to text;type by voice;transcribe;open mic", settings=("speech",)),
    Entry("reach", "Messages to you", "Settings, then Reach me", "/settings/reach-me", "How bots and tasks reach you: the app, a messenger, a text or a phone call.",
          "message me;text me;notify me;telegram;whatsapp;discord;signal;sms;imessage;quiet hours;do not disturb", ("message_me", "notify_me_by_text"), settings=("reach-me", "notifications")),
    Entry("models", "Models", "the model menu above the message box; add one in Settings, then Add Models", "/settings/add-models", "Which model answers. Claude, Codex, Gemini, API keys and local models.",
          "model;change model;switch model;which model;ai model;claude;codex;gpt;gemini;grok;add a model;api key;openai key;chatgpt;subscription;sign in with claude;openrouter;provider;effort;thinking", needs=("model",), settings=("add-models", "added-models")),
    Entry("connectors", "Connectors", "Settings, then Connectors", "/settings/connections", "Other services chats and bots can use, and what each may do.",
          "connector;connect;integrations;integration;mcp;tool server;connected apps;accounts;google drive;drive;sheets;forms;onedrive;slack;notion;highlevel;twitter;x;link an account",
          ("add_mcp_server", "request_connector_grant", "send_file_to_app", "google_drive", "google_sheets", "google_forms", "microsoft_files", "highlevel_*", "x_*", "rea_*"),
          settings=("connections", "bot-keys", "bot-logins")),
    Entry("contacts", "Contacts", "Settings, then Connectors", "/settings/connections", "People from your synced address book.",
          "contact;address book;phone number of;email address of;people", ("list_contacts",)),
    Entry("skills", "Skills", "Settings, then Skill library; more in Tool Store", "/settings/bot-skill-library", "Saved step-by-step procedures every model can follow.",
          "skill;procedure;recipe;how to;teach you;workflow", ("list_skills", "search_skills", "read_skill", "save_skill", "skill_*"), settings=("bot-skill-library",)),
    Entry("rules", "Standing rules and know-how", "Settings, then Standing rules or Know-how", "/settings/standing-rules", "What you told it to always or never do, and what it learned from finished work.",
          "standing rule;always do;never do;from now on;remember this;corrections;know how;what did you learn;learned;about you;what do you know about me;what do you remember;forget what you learned;forget",
          ("save_standing_rule", "list_standing_rules", "remove_standing_rule", "read_know_how"), settings=("standing-rules", "know-how", "bot-about-you")),
    Entry("computer", "Computer use", "asked for in a chat, watched beside it", "/settings/computer-use", "A contained browser a model operates while you watch, and can take over.",
          "computer use;use the browser;click on a website;operate a website;fill in a form;agent desktop;look up a page;take over", ("computer", "browse"), ("computer",),
          settings=("computer-use", "bot-computers")),
    Entry("videos", "Studio", "Studio, a tab from Tool Store", "/tab/studio", "Make and edit videos, characters and a content channel, from idea to post.",
          "video;videos;film;movie;clip;animation;narration;reel;shorts;youtube;instagram;content;channel;character;style;trailer",
          ("video_*", "character_*", "style_*", "content_studio_*", "creative_tools"), ("tab:studio",)),
    Entry("tab-work", "Work inside tabs", "the tab itself, in the sidebar", "", "Open tasks inside added tabs such as the CRM: follow-ups, courses, deals.",
          "crm;follow ups;follow up;leads;deals;clients;customers;school;homework;assignments;courses", ("list_tab_tasks", "read_tab_task", "complete_tab_task", "tab_look", "tab_change")),
    Entry("data", "Tables and charts", "in a chat, from a file you attach", "", "Load a spreadsheet, ask it questions, show tables and charts, and export the result.",
          "spreadsheet;excel;csv;table;chart;graph;data;analyse data;sql;widget;dashboard in a chat", ("data_*", "show_widget", "update_widget")),
    Entry("research", "Helpers in a chat", "in any chat", "", "Give up to three research jobs to helpers that work side by side.",
          "research;parallel;delegate;sub agents;subagents;in the background", ("delegate", "helper_results")),
    Entry("mac", "Your Mac", "Settings, then Remote access", "/settings/remote", "Messages, Photos, files and the iPhone mirror of a paired Mac.",
          "mac;macbook;messages on my mac;text someone;send a text;text message;photos;my photos;iphone mirror;imessage history", ("mac_*",), ("mac",), settings=("remote",)),
    Entry("phone-app", "The iPhone app and other devices", "Settings, then Remote access", "/settings/remote", f"Use this same {APP_NAME} from a phone or another computer.",
          "iphone;ipad;phone app;mobile app;pair my phone;pairing code;remote;from my phone;from another computer;laptop;my other computer;qr code;tailscale;web address", settings=("remote",)),
    Entry("roblox", "Roblox", "in a chat, from Tool Store", "/tool-store", "Work in Roblox Studio and find assets.", "roblox;luau;roblox game", ("roblox_*",)),
    Entry("search", "Search", "Search at the bottom of the sidebar, or Ctrl+K", "", "Jump to any page, chat, task or setting by typing.",
          "search everything;command palette;find anything;jump to;keyboard shortcut;shortcuts", settings=("shortcuts",)),
    Entry("stop", "Stop everything", "Settings, then Safety", "/settings/safety", "One switch that stops and holds every bot, task and send, and who may never be mailed.",
          "kill switch;stop everything;emergency;pause everything;hold;block a person;blocked;safety", settings=("safety", "permissions")),
    Entry("activity", "What it did and what it cost", "Settings, then Runs, Usage and spend, or Logs", "/settings/runs", "Every run step by step, spend and limits, errors, and files to restore.",
          "usage;cost;spend;spending;budget;limits;tokens;logs;errors;what did you do;activity;undo;restore a file;checkpoint;backup;backups",
          settings=("runs", "bot-usage", "logs", "file-checkpoints", "sandbox-changes", "system", "bot-housekeeping")),
    Entry("version", "Version and updates", "", "", f"The desktop app looks for a newer {APP_NAME} by itself, downloads it and asks to restart.",
          "version;what version;which version;update;updates;update the app;new version;latest version;upgrade;release;what is new"),
    Entry("inside", f"How {APP_NAME} is built", "", "", "Documents on its own architecture, for whoever extends it.",
          "architecture;source code;how are you built;how does it work inside;specs;spec", ("list_specs", "read_spec")),
)

BY_ID = {entry.id: entry for entry in ENTRIES}
