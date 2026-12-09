// Hostile sample content for sanitisation tests. Nothing here is real.

export const shareId = "hostile-share";

export const collection = {
  name: "Hostile <script>alert('collection')</script> sample",
  urlId: "HoStileCol",
  description: `Intro <script>alert('desc')</script> and <img src=x onerror=alert('desc')>\n\n[bad](javascript:alert('desc'))`,
};

export const PAYLOAD = `<script>alert('x')</script>

<img src=x onerror=alert(1)>

<svg onload=alert(1)></svg>

<iframe src="https://evil.example/"></iframe>

<a href="javascript:alert(1)">raw anchor</a>

<div onclick="alert(1)">raw div</div>

<style>body{display:none}</style>

<form action="https://evil.example"><input name=x></form>

<meta http-equiv="refresh" content="0;url=https://evil.example">

<base href="https://evil.example/">

<object data="x"></object>

[js](javascript:alert(1))
[js caps](JaVaScRiPt:alert(1))
[js tab](  javascript:alert(1))
[js entity](&#106;avascript:alert(1))
[js encoded](jav&#x09;ascript:alert(1))
[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)
[vb](vbscript:msgbox(1))
[file](file:///etc/passwd)
[proto-relative](//evil.example/x)
[ftp](ftp://evil.example/x)

<javascript:alert(1)>

![js image](javascript:alert(1))
![data image](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)
![remote tracker](https://evil.example/pixel.png)
![x" onerror="alert(1)](https://evil.example/a.png "t" onerror="alert(1)")

[title quote](https://example.org/ "x\\" onmouseover=\\"alert(1)")
[title quote 2](https://example.org/ 'a" onmouseover="alert(1)')
[url quote](https://example.org/"onmouseover="alert(1))
[url angle](<https://example.org/"><script>alert(1)</script>>)

[ref link][r]

[r]: javascript:alert(1)

Autolink: https://example.org/?a="><script>alert(1)</script>

Mention: @[Mallory <script>alert(1)</script>](mention://0f1b2c3d-0000-4000-8000-000000000001/user/0f1b2c3d-0000-4000-8000-000000000002)
Mention bad: @[Evil](mention://x"onmouseover="alert(1)/user/y)

Highlight attr trick: [link](https://example.org/?q==a"onmouseover="alert(1)==)

==<script>alert(1)</script>==

:::info
<script>alert('in notice')</script>
:::

:::"><script>alert(1)</script>
bad notice
:::

- [ ] <script>alert('task')</script>
- [x] "><img src=x onerror=alert(1)>

| a | b <script>alert(1)</script> |
| - | - |
| <img src=x onerror=alert(1)> | [x](javascript:alert(1)) |

\`\`\`html
<script>alert('in code')</script>
\`\`\`
`;

export const docs = [
  {
    id: "h0000001-0000-4000-8000-000000000001",
    urlId: "HoStileOne",
    slug: "hostile-one",
    title: `Title <img src=x onerror=alert(1)> & "quotes"`,
    updatedAt: "2026-11-20T10:30:00.000Z",
    text: `# Top\n\n## Heading "><script>alert(1)</script>\n\n## Another <img src=x onerror=alert(2)> heading\n\n## Third \`"><script>alert(3)</script>\` heading\n\n### <script>alert(4)</script>\n\n${PAYLOAD}`,
    children: [
      {
        id: "h0000001-0000-4000-8000-000000000002",
        urlId: "HoStileTwo",
        slug: "hostile-two",
        title: `"><script>alert('t2')</script>`,
        updatedAt: "2026-11-21T09:00:00.000Z",
        text: `Plain body, hostile title.\n\n[to one](/s/hostile-share/doc/hostile-one-HoStileOne)\n[unpublished](/s/hostile-share/doc/zzz-"onmouseover="alert(1)-NotPublish1)\n`,
        children: [],
      },
    ],
  },
  {
    id: "h0000002-0000-4000-8000-000000000001",
    urlId: "HoStile3rd",
    slug: "hostile-three",
    title: `javascript:alert(1)`,
    updatedAt: "2026-11-22T09:00:00.000Z",
    text: "Body.\n\n```markdown\nTo add a picture write ![alt](/api/files.get?key=png-code) or ![gone](/api/files.get?key=missing-code).\n```\n",
    children: [],
  },
];
