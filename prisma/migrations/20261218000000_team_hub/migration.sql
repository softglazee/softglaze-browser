-- Team Hub (in-app team chat, threads, tasks, inbox). New tables only; nothing existing changes.
-- Times are epoch milliseconds (INTEGER) because the Team Hub service reads and writes them with plain
-- SQL (src/main/team/store.js). Every row has a uid (UUID) so a later cloud stage can sync it without
-- duplicates.
CREATE TABLE "Conversation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'none',
    "subjectId" INTEGER,
    "title" TEXT,
    "dmKey" TEXT,
    "createdById" INTEGER,
    "archivedAt" INTEGER,
    "createdAt" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "Conversation_uid_key" ON "Conversation"("uid");
CREATE UNIQUE INDEX "Conversation_dmKey_key" ON "Conversation"("dmKey");
CREATE UNIQUE INDEX "Conversation_thread_key" ON "Conversation"("kind", "subjectType", "subjectId");
CREATE INDEX "Conversation_kind_idx" ON "Conversation"("kind");

CREATE TABLE "ConversationMember" (
    "conversationId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "lastReadAt" INTEGER NOT NULL DEFAULT 0,
    "muted" INTEGER NOT NULL DEFAULT 0,
    "joinedAt" INTEGER NOT NULL,
    PRIMARY KEY ("conversationId", "memberId")
);
CREATE INDEX "ConversationMember_memberId_idx" ON "ConversationMember"("memberId");

CREATE TABLE "Message" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "conversationId" INTEGER NOT NULL,
    "authorId" INTEGER,
    "kind" TEXT NOT NULL DEFAULT 'text',
    "body" TEXT NOT NULL DEFAULT '',
    "bodyFold" TEXT NOT NULL DEFAULT '',
    "mentionsJson" TEXT NOT NULL DEFAULT '[]',
    "cardsJson" TEXT NOT NULL DEFAULT '[]',
    "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
    "hasLink" INTEGER NOT NULL DEFAULT 0,
    "requireAck" INTEGER NOT NULL DEFAULT 0,
    "pinned" INTEGER NOT NULL DEFAULT 0,
    "editedAt" INTEGER,
    "hiddenAt" INTEGER,
    "hiddenById" INTEGER,
    "deletedAt" INTEGER,
    "deletedById" INTEGER,
    "createdAt" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "Message_uid_key" ON "Message"("uid");
CREATE INDEX "Message_conversationId_id_idx" ON "Message"("conversationId", "id");
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");
CREATE INDEX "Message_authorId_idx" ON "Message"("authorId");
CREATE INDEX "Message_createdAt_idx" ON "Message"("createdAt");

CREATE TABLE "MessageAck" (
    "messageId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "ackAt" INTEGER NOT NULL,
    PRIMARY KEY ("messageId", "memberId")
);

CREATE TABLE "Task" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'none',
    "subjectId" INTEGER,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'todo',
    "listKey" TEXT,
    "assigneeId" INTEGER,
    "dueAt" INTEGER,
    "createdById" INTEGER,
    "doneAt" INTEGER,
    "doneById" INTEGER,
    "conversationId" INTEGER,
    "createdAt" INTEGER NOT NULL,
    "updatedAt" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "Task_uid_key" ON "Task"("uid");
CREATE INDEX "Task_assigneeId_status_idx" ON "Task"("assigneeId", "status");
CREATE INDEX "Task_subject_idx" ON "Task"("subjectType", "subjectId");

CREATE TABLE "AccessRequest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "profileId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'use',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedById" INTEGER,
    "decidedAt" INTEGER,
    "createdAt" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "AccessRequest_uid_key" ON "AccessRequest"("uid");
CREATE INDEX "AccessRequest_profileId_memberId_idx" ON "AccessRequest"("profileId", "memberId");
CREATE INDEX "AccessRequest_status_idx" ON "AccessRequest"("status");

CREATE TABLE "InboxItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "memberId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "messageId" INTEGER,
    "taskId" INTEGER,
    "requestId" INTEGER,
    "conversationId" INTEGER,
    "subjectType" TEXT,
    "subjectId" INTEGER,
    "actorId" INTEGER,
    "createdAt" INTEGER NOT NULL,
    "readAt" INTEGER
);
CREATE UNIQUE INDEX "InboxItem_uid_key" ON "InboxItem"("uid");
CREATE INDEX "InboxItem_memberId_readAt_idx" ON "InboxItem"("memberId", "readAt");
CREATE INDEX "InboxItem_memberId_createdAt_idx" ON "InboxItem"("memberId", "createdAt");

CREATE TABLE "TeamFile" (
    "uid" TEXT NOT NULL PRIMARY KEY,
    "uploaderId" INTEGER,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "messageId" INTEGER,
    "createdAt" INTEGER NOT NULL
);
CREATE INDEX "TeamFile_messageId_idx" ON "TeamFile"("messageId");
