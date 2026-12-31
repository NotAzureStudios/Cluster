import type { PacketKind } from "@cluster/shared";

type Part = { section: string } | { note: string; text: string };
export type PacketStarter = { key: string; title: string; kind: PacketKind; color: string; parts: Part[] };

/** Packets to start from. Everything in them is an ordinary note to write over. */
export const PACKET_STARTERS: PacketStarter[] = [
  { key: "onboarding", title: "Welcome to the studio", kind: "onboarding", color: "#2f7fb8", parts: [
    { section: "Start here" },
    { note: "Welcome", text: "# Welcome\n\nGlad you're here. This walks you through your first week.\n\n**Your first day**\n- Say hi in chat\n- Set your picture and working hours\n- Find your team on the People page\n\n**Who to ask**\n- Day to day: your lead\n- Accounts and access: an admin\n" },
    { note: "What we're making", text: "# What we're making\n\nA short pitch for each project, and where it is right now.\n\n**The project**\nOne or two sentences.\n\n**Who it's for**\n\n**Where it stands**\n" },
    { section: "Getting set up" },
    { note: "Tools and accounts", text: "# Tools and accounts\n\n- [ ] Install the desktop app\n- [ ] Install Git and sign in\n- [ ] Install the engine version the project uses\n- [ ] Open the project once and check it builds\n\nStuck on one? Ask before losing an hour to it.\n" },
    { note: "How we work", text: "# How we work\n\n**Cards** are the source of truth. If it isn't on the board, it isn't being worked on.\n\n**Reviews** go through the project's review step.\n\n**Meetings** are short. Notes go in the project.\n\n**Time off** goes on the calendar.\n" },
    { section: "Your first task" },
    { note: "A small first task", text: "# A small first task\n\nPick something you can finish this week.\n\n1. Read the card\n2. Ask one question about it\n3. Make the change\n4. Send it for review\n" },
  ] },
  { key: "style", title: "Style guide", kind: "guide", color: "#8a5bd6", parts: [
    { section: "Look" },
    { note: "The idea", text: "# The idea\n\nThree words that describe the look, and what each one means in practice.\n\n1. \n2. \n3. \n" },
    { note: "Color", text: "# Color\n\nMain, accent and background colors, and where each one is used.\n\n**Do**\n- \n\n**Don't**\n- \n" },
    { note: "Shapes and materials", text: "# Shapes and materials\n\nWhat edges, surfaces and wear look like. Drop pictures in here.\n" },
    { section: "Words" },
    { note: "How we write", text: "# How we write\n\n**Names** of places, characters and items.\n\n**Tone** in one sentence.\n\n**Words we use** and words we don't.\n" },
    { section: "Making things" },
    { note: "Files and names", text: "# Files and names\n\n**Naming**\n`Type_Name_Variant_01`\n\n**Sizes and formats**\n\n**Where finished files go**\n" },
  ] },
  { key: "handoff", title: "Project handoff", kind: "handoff", color: "#1f9d74", parts: [
    { section: "Overview" },
    { note: "What this is", text: "# What this is\n\nWhat's being handed over, and to whom.\n\n**State right now**\n\n**What's left**\n- \n" },
    { section: "Files" },
    { note: "What's in here", text: "# What's in here\n\nAdd the files below this page, then list what each one is for.\n\n- \n" },
    { section: "Using it" },
    { note: "How to run it", text: "# How to run it\n\n1. \n2. \n3. \n\n**Known problems**\n- \n" },
    { note: "Rights and credits", text: "# Rights and credits\n\nWho made what, what's licensed, and what can't be reused.\n" },
    { note: "Who to contact", text: "# Who to contact\n\nWho answers questions after today, and how to reach them.\n" },
  ] },
  { key: "howto", title: "How to", kind: "guide", color: "#c9742c", parts: [
    { note: "Before you start", text: "# Before you start\n\nWhat this gets you, how long it takes, and what you need.\n\n- \n" },
    { note: "Steps", text: "# Steps\n\n1. \n2. \n3. \n\nPut a picture under any step that's hard to describe.\n" },
    { note: "If it goes wrong", text: "# If it goes wrong\n\n**You see this**\nDo that.\n" },
  ] },
  { key: "policy", title: "Studio rules", kind: "policy", color: "#b84a5c", parts: [
    { note: "Why we have these", text: "# Why we have these\n\nOne short paragraph in plain words.\n" },
    { section: "The rules" },
    { note: "Working together", text: "# Working together\n\n- \n\nAdd a policy after this page to have people sign it.\n" },
    { note: "Keeping things private", text: "# Keeping things private\n\nWhat can be shown outside the studio, and what can't.\n" },
  ] },
];
