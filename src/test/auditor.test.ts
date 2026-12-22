import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { auditPrismaSchema, DEFAULT_RULE_CONFIG } from '../auditor';

describe('Prisma Schema Quick-Audit', () => {
  it('detects PRISMA001 (missing FK index) and provides quickFixData', () => {
    const schema = `
model Post {
  id        Int      @id
  authorId  Int
  author    User     @relation(fields: [authorId], references: [id], onDelete: Cascade)
  updatedAt DateTime @updatedAt
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.modelCount, 1);
    assert.equal(result.findings.length, 1);
    const finding = result.findings[0];
    assert.equal(finding.ruleId, 'PRISMA001');
    assert.equal(finding.severity, 'warning');
    assert.ok(finding.quickFixData);
    assert.equal(finding.quickFixData.fieldName, 'authorId');
    assert.equal(finding.quickFixData.modelEndLine, 6);
  });

  it('does not flag PRISMA001 when FK is covered by @@index, @unique, or @id', () => {
    const schema = `
model Profile {
  userId    Int      @id
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  orgId     Int      @unique
  org       Org      @relation(fields: [orgId], references: [id], onDelete: Cascade)
  teamId    Int
  team      Team     @relation(fields: [teamId], references: [id], onDelete: Restrict)
  updatedAt DateTime @updatedAt

  @@index([teamId])
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 0);
  });

  it('detects PRISMA002 (missing @updatedAt)', () => {
    const schema = `
model Tag {
  id   Int    @id
  name String
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].ruleId, 'PRISMA002');
    assert.equal(result.findings[0].severity, 'info');
  });

  it('detects PRISMA003 (missing @id or @@id)', () => {
    const schema = `
model Session {
  token     String
  updatedAt DateTime @updatedAt
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].ruleId, 'PRISMA003');
    assert.equal(result.findings[0].severity, 'error');
  });

  it('accepts composite @@id as primary key for PRISMA003', () => {
    const schema = `
model PostTag {
  postId    Int
  tagId     Int
  updatedAt DateTime @updatedAt

  @@id([postId, tagId])
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 0);
  });

  it('detects PRISMA004 (unindexed email, slug, username)', () => {
    const schema = `
model Account {
  id        Int      @id
  email     String
  slug      String   @unique
  username  String
  updatedAt DateTime @updatedAt
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 2);
    assert.deepEqual(
      result.findings.map((f) => f.ruleId),
      ['PRISMA004', 'PRISMA004']
    );
    assert.ok(result.findings[0].message.includes('email'));
    assert.ok(result.findings[1].message.includes('username'));
  });

  it('detects PRISMA005 (relation without explicit onDelete) only on owning side', () => {
    const schema = `
model User {
  id        Int      @id
  posts     Post[]   @relation("UserPosts")
  updatedAt DateTime @updatedAt
}

model Post {
  id        Int      @id
  authorId  Int
  author    User     @relation("UserPosts", fields: [authorId], references: [id])
  updatedAt DateTime @updatedAt

  @@index([authorId])
}
`;
    const result = auditPrismaSchema(schema);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].ruleId, 'PRISMA005');
    assert.equal(result.findings[0].modelName, 'Post');
    assert.equal(result.findings[0].severity, 'warning');
  });

  it('respects rule toggle configuration', () => {
    const schema = `
model Broken {
  email String
}
`;
    const result = auditPrismaSchema(schema, {
      ...DEFAULT_RULE_CONFIG,
      PRISMA002: false,
      PRISMA003: false,
      PRISMA004: false,
    });
    assert.equal(result.findings.length, 0);
  });

  it('audits test/sample.prisma with expected findings', () => {
    const samplePath = path.resolve(__dirname, '../../test/sample.prisma');
    const content = fs.readFileSync(samplePath, 'utf8');
    const result = auditPrismaSchema(content);
    assert.equal(result.modelCount, 3);
    const ruleIds = result.findings.map((f) => f.ruleId).sort();
    assert.deepEqual(ruleIds, [
      'PRISMA001',
      'PRISMA002',
      'PRISMA003',
      'PRISMA004',
      'PRISMA004',
      'PRISMA005',
    ]);
  });
});
