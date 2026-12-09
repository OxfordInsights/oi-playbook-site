// Sample content only. Not real Oxford Insights material.
// A realistic collection: 9 documents, three levels deep.

export const shareId = "pbk-sample-share";

export const collection = {
  name: "Sample Playbook",
  urlId: "CoLLecT1on",
  description:
    "This is **sample content** for testing. It describes how a fictional team delivers work.\n\nStart with [How we deliver](/s/pbk-sample-share/doc/how-we-deliver-HoWdEL1ver).",
};

// 1x1 transparent PNG
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

const LIFECYCLE = `Every project follows the same four stages. We keep them short, and we say what is *done* at the end of each.

## Discovery

Talk to users and to the people who run the service. See the [kick-off checklist](/s/pbk-sample-share/doc/kick-off-checklist-KiCkoFF1is#h-before-you-start) before the first meeting.

## Alpha

Build the smallest thing that answers the riskiest question. ==Show it early.==

![Whiteboard from an alpha workshop](/api/files.get?key=png-1&sig=abc " =300x200")

## Beta

Run it with real users. Review it with the [quality and review](/s/pbk-sample-share/doc/quality-and-review-QuAL1tyRev) guide.

## Live

:::info
Hand over to the service owner with a written support plan.
:::

:::warning
Do not skip the retrospective.
:::

:::tip
Keep a decision log.
:::

:::success
Team happy and client signed off.
:::

An old internal page is at [the risk register](/s/pbk-sample-share/doc/risk-register-PrivateR1s) (not public).

See also the [whole collection](/s/pbk-sample-share/collection/sample-playbook-CoLLecT1on) and a diagram: ![svg diagram](/api/files.get?key=svg-1&sig=abc) and a missing one: ![gone](/api/files.get?key=missing&sig=abc).

Absolute image: ![remote](http://127.0.0.1:__PORT__/api/files.get?key=png-2).
`;

const KICKOFF = `## Before you start

- [ ] Agree who the client lead is
- [x] Book the kick-off meeting
- [ ] Share the **sample** brief

## In the room

Ask: _what does good look like?_ Cost & scope matter; so does "plain English".

\`\`\`
==not a highlight== inside code
\`\`\`

Inline \`==also code==\` stays as it is. But ==this one== is a highlight.

| Stage | Owner | Output |
| ----- | ----- | ------ |
| Discovery | Lead | Notes |
| Alpha | Designer | Prototype |

Written by @[Sam Example](mention://0f1b2c3d-0000-4000-8000-000000000001/user/0f1b2c3d-0000-4000-8000-000000000002).
`;

export const docs = [
  {
    id: "d0000001-0000-4000-8000-000000000001",
    urlId: "HoWdEL1ver",
    slug: "how-we-deliver",
    title: "How we deliver",
    updatedAt: "2026-11-20T10:30:00.000Z",
    text: `# How we deliver\n\nOur delivery approach in one page. Sample content.\n\n## Why it matters\n\nProjects go better with a shared routine.\n\n## What good looks like\n\nSmall steps, written down.\n\n## Where to start\n\nBegin with the [project lifecycle](/s/pbk-sample-share/doc/project-lifecycle-PrOjLifeCy).\n\n## Search term: project\n\nThe word project appears here on purpose.\n`,
    children: [
      {
        id: "d0000001-0000-4000-8000-000000000002",
        urlId: "PrOjLifeCy",
        slug: "project-lifecycle",
        title: "Project lifecycle",
        updatedAt: "2026-11-21T09:00:00.000Z",
        text: LIFECYCLE,
        children: [
          {
            id: "d0000001-0000-4000-8000-000000000003",
            urlId: "KiCkoFF1is",
            slug: "kick-off-checklist",
            title: "Kick-off checklist",
            updatedAt: "2026-11-22T09:00:00.000Z",
            text: KICKOFF,
            children: [],
          },
        ],
      },
      {
        id: "d0000001-0000-4000-8000-000000000004",
        urlId: "QuAL1tyRev",
        slug: "quality-and-review",
        title: "Quality & review",
        updatedAt: "2026-11-23T09:00:00.000Z",
        text: `Every deliverable gets a second pair of eyes.\n\nSee [Our principles](/s/pbk-sample-share/doc/our-principles-PrInCiPl3s) and [Glossary](/doc/glossary-GL0ssaryAA).\n\n### Peer review\n\nTwo people, thirty minutes.\n`,
        children: [],
      },
    ],
  },
  {
    id: "d0000002-0000-4000-8000-000000000001",
    urlId: "PrInCiPl3s",
    slug: "our-principles",
    title: "Our principles",
    updatedAt: "2026-11-24T09:00:00.000Z",
    text: `We work in the open and write things down.\n\nExternal reading: [GOV.UK service manual](https://www.gov.uk/service-manual) and [email us](mailto:hello@example.org).\n`,
    children: [
      {
        id: "d0000002-0000-4000-8000-000000000002",
        urlId: "W0rkOpenLy",
        slug: "working-in-the-open",
        title: "Working in the open",
        // no updatedAt: share does not show last updated for this doc
        text: `Publish early. Share notes. Overview of how: see [Overview](/s/pbk-sample-share/doc/overview-OvErV1ewAA).\n`,
        children: [
          {
            id: "d0000002-0000-4000-8000-000000000003",
            urlId: "OvErV1ewAA",
            slug: "overview",
            title: "Overview",
            updatedAt: "2026-11-25T09:00:00.000Z",
            text: `Third level page named Overview.\n`,
            children: [],
          },
        ],
      },
      {
        id: "d0000002-0000-4000-8000-000000000004",
        urlId: "NoTes0neAA",
        slug: "notes",
        title: "Notes",
        updatedAt: "2026-11-25T09:00:00.000Z",
        text: `First notes page.\n`,
        children: [],
      },
      {
        id: "d0000002-0000-4000-8000-000000000005",
        urlId: "NoTesTwoAA",
        slug: "notes-2",
        title: "Notes",
        updatedAt: "2026-11-25T09:00:00.000Z",
        text: `Second page with the same title.\n`,
        children: [],
      },
    ],
  },
  {
    id: "d0000003-0000-4000-8000-000000000001",
    urlId: "GL0ssaryAA",
    slug: "glossary",
    title: "Glossary",
    updatedAt: "2026-11-26T09:00:00.000Z",
    text: `Template pack: [Download the checklist](/api/files.get?key=pdf-1&sig=abc) and [Broken attachment](/api/files.get?key=missing&sig=abc).\n\nA term: **alpha** — a small test of an idea.\n`,
    children: [],
  },
];
