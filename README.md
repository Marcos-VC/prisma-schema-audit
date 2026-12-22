# Prisma Schema Quick-Audit

Fast, zero-dependency static analysis and linting for **Prisma** (`schema.prisma`) files in Visual Studio Code.

Catch common Prisma schema performance pitfalls, missing database indexes, missing primary keys, and unsafe relation delete behaviors right inside the editor and **Problems** panel—with one-click Quick Fixes and no runtime dependencies.

## Features

- **Zero Runtime Dependencies**: Uses only the VS Code API and a lightweight built-in Prisma `model { ... }` parser.
- **Instant Editor Diagnostics**: Runs automatically when opening or saving any `.prisma` file.
- **One-Click Quick Fix**: Automatically inserts `@@index([field])` at the end of a model for `PRISMA001`.
- **Audit Summary Command**: Run **Prisma Audit: Show Summary** from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) to view model counts and rule breakdowns in the Output panel and notifications.
- **Fully Configurable**: Toggle every audit rule on or off in VS Code settings.

---

## Audit Rules

### `PRISMA001` — Missing Index on Foreign Key (`Warning`)

Detects scalar foreign key fields referenced in `@relation(fields: [...])` that do not have an `@@index([field])`, `@unique`, or `@id`. Missing foreign key indexes can cause slow `JOIN`s and full table scans in PostgreSQL and MySQL.

**Before:**
```prisma
model Post {
  id       Int  @id @default(autoincrement())
  authorId Int
  author   User @relation(fields: [authorId], references: [id], onDelete: Cascade)
}
```

**After (using Quick Fix: `Add @@index([authorId])`):**
```prisma
model Post {
  id       Int  @id @default(autoincrement())
  authorId Int
  author   User @relation(fields: [authorId], references: [id], onDelete: Cascade)

  @@index([authorId])
}
```

---

### `PRISMA002` — Missing `@updatedAt` (`Info`)

Notifies when a model does not declare an `@updatedAt` timestamp field, which is helpful for auditing, caching, and incremental syncs.

```prisma
model User {
  id        Int      @id @default(autoincrement())
  updatedAt DateTime @updatedAt
}
```

---

### `PRISMA003` — Missing `@id` or `@@id` (`Error`)

Reports an error when a `model` block does not declare a primary key (`@id` on a field or composite `@@id([...])`).

```prisma
model AuditLog {
  id     Int    @id @default(autoincrement())
  action String
}
```

---

### `PRISMA004` — Unindexed Lookup Field (`Info`)

Hints when a model defines `email`, `slug`, or `username` without `@unique` or `@@index`, as these fields are commonly queried in `WHERE` clauses.

```prisma
model User {
  id       Int    @id @default(autoincrement())
  email    String @unique
  username String
  @@index([username])
}
```

---

### `PRISMA005` — Relation Without Explicit `onDelete` (`Warning`)

Warns when a `@relation(fields: [...], references: [...])` attribute does not explicitly declare an `onDelete:` referential action (such as `Cascade`, `SetNull`, `Restrict`, or `NoAction`), preventing unintended database defaults.

```prisma
model Post {
  id       Int  @id @default(autoincrement())
  authorId Int
  author   User @relation(fields: [authorId], references: [id], onDelete: Cascade)

  @@index([authorId])
}
```

---

## Commands

- **`Prisma Audit: Show Summary`** (`prismaQuickAudit.showSummary`): Audits the active `.prisma` file (or the workspace `schema.prisma`) and prints a full summary to the **Prisma Quick-Audit** Output channel.

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `prismaQuickAudit.enable` | `true` | Enable or disable Prisma Schema Quick-Audit. |
| `prismaQuickAudit.rules.PRISMA001` | `true` | Missing index on foreign key (`Warning`). |
| `prismaQuickAudit.rules.PRISMA002` | `true` | Missing `@updatedAt` field (`Info`). |
| `prismaQuickAudit.rules.PRISMA003` | `true` | Missing `@id` or `@@id` primary key (`Error`). |
| `prismaQuickAudit.rules.PRISMA004` | `true` | Unindexed `email`, `slug`, or `username` (`Info`). |
| `prismaQuickAudit.rules.PRISMA005` | `true` | Relation without explicit `onDelete` (`Warning`). |

## Development

```bash
npm install
npm run compile
npm test
```

Package for VS Code Marketplace:

```bash
npx @vscode/vsce package
```
