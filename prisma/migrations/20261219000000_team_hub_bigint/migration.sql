-- Team Hub: every epoch-millisecond column becomes BIGINT. Prisma reads columns declared INTEGER as 32-bit in raw
-- queries, so a real time such as 1797296662484 failed with "does not fit in an INT column". Each table is rebuilt
-- (create, copy, drop, rename, indexes) and keeps its rows.

CREATE TABLE "new_Conversation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'none',
    "subjectId" INTEGER,
    "title" TEXT,
    "dmKey" TEXT,
    "createdById" INTEGER,
    "archivedAt" BIGINT,
    "createdAt" BIGINT NOT NULL
);
INSERT INTO "new_Conversation" ("id", "uid", "kind", "subjectType", "subjectId", "title", "dmKey", "createdById", "archivedAt", "createdAt") SELECT "id", "uid", "kind", "subjectType", "subjectId", "title", "dmKey", "createdById", "archivedAt", "createdAt" FROM "Conversation";
DROP TABLE "Conversation";
ALTER TABLE "new_Conversation" RENAME TO "Conversation";
CREATE UNIQUE INDEX "Conversation_uid_key" ON "Conversation"("uid");
CREATE UNIQUE INDEX "Conversation_dmKey_key" ON "Conversation"("dmKey");
CREATE UNIQUE INDEX "Conversation_thread_key" ON "Conversation"("kind", "subjectType", "subjectId");
CREATE INDEX "Conversation_kind_idx" ON "Conversation"("kind");

CREATE TABLE "new_ConversationMember" (
    "conversationId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "lastReadAt" BIGINT NOT NULL DEFAULT 0,
    "muted" INTEGER NOT NULL DEFAULT 0,
    "joinedAt" BIGINT NOT NULL,
    PRIMARY KEY ("conversationId", "memberId")
);
INSERT INTO "new_ConversationMember" ("conversationId", "memberId", "lastReadAt", "muted", "joinedAt") SELECT "conversationId", "memberId", "lastReadAt", "muted", "joinedAt" FROM "ConversationMember";
DROP TABLE "ConversationMember";
ALTER TABLE "new_ConversationMember" RENAME TO "ConversationMember";
CREATE INDEX "ConversationMember_memberId_idx" ON "ConversationMember"("memberId");

CREATE TABLE "new_Message" (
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
    "editedAt" BIGINT,
    "hiddenAt" BIGINT,
    "hiddenById" INTEGER,
    "deletedAt" BIGINT,
    "deletedById" INTEGER,
    "createdAt" BIGINT NOT NULL
);
INSERT INTO "new_Message" ("id", "uid", "conversationId", "authorId", "kind", "body", "bodyFold", "mentionsJson", "cardsJson", "attachmentsJson", "hasLink", "requireAck", "pinned", "editedAt", "hiddenAt", "hiddenById", "deletedAt", "deletedById", "createdAt") SELECT "id", "uid", "conversationId", "authorId", "kind", "body", "bodyFold", "mentionsJson", "cardsJson", "attachmentsJson", "hasLink", "requireAck", "pinned", "editedAt", "hiddenAt", "hiddenById", "deletedAt", "deletedById", "createdAt" FROM "Message";
DROP TABLE "Message";
ALTER TABLE "new_Message" RENAME TO "Message";
CREATE UNIQUE INDEX "Message_uid_key" ON "Message"("uid");
CREATE INDEX "Message_conversationId_id_idx" ON "Message"("conversationId", "id");
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");
CREATE INDEX "Message_authorId_idx" ON "Message"("authorId");
CREATE INDEX "Message_createdAt_idx" ON "Message"("createdAt");

CREATE TABLE "new_MessageAck" (
    "messageId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "ackAt" BIGINT NOT NULL,
    PRIMARY KEY ("messageId", "memberId")
);
INSERT INTO "new_MessageAck" ("messageId", "memberId", "ackAt") SELECT "messageId", "memberId", "ackAt" FROM "MessageAck";
DROP TABLE "MessageAck";
ALTER TABLE "new_MessageAck" RENAME TO "MessageAck";

CREATE TABLE "new_Task" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'none',
    "subjectId" INTEGER,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'todo',
    "listKey" TEXT,
    "assigneeId" INTEGER,
    "dueAt" BIGINT,
    "createdById" INTEGER,
    "doneAt" BIGINT,
    "doneById" INTEGER,
    "conversationId" INTEGER,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT NOT NULL
);
INSERT INTO "new_Task" ("id", "uid", "subjectType", "subjectId", "title", "status", "listKey", "assigneeId", "dueAt", "createdById", "doneAt", "doneById", "conversationId", "createdAt", "updatedAt") SELECT "id", "uid", "subjectType", "subjectId", "title", "status", "listKey", "assigneeId", "dueAt", "createdById", "doneAt", "doneById", "conversationId", "createdAt", "updatedAt" FROM "Task";
DROP TABLE "Task";
ALTER TABLE "new_Task" RENAME TO "Task";
CREATE UNIQUE INDEX "Task_uid_key" ON "Task"("uid");
CREATE INDEX "Task_assigneeId_status_idx" ON "Task"("assigneeId", "status");
CREATE INDEX "Task_subject_idx" ON "Task"("subjectType", "subjectId");

CREATE TABLE "new_AccessRequest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "uid" TEXT NOT NULL,
    "profileId" INTEGER NOT NULL,
    "memberId" INTEGER NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'use',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedById" INTEGER,
    "decidedAt" BIGINT,
    "createdAt" BIGINT NOT NULL
);
INSERT INTO "new_AccessRequest" ("id", "uid", "profileId", "memberId", "level", "status", "decidedById", "decidedAt", "createdAt") SELECT "id", "uid", "profileId", "memberId", "level", "status", "decidedById", "decidedAt", "createdAt" FROM "AccessRequest";
DROP TABLE "AccessRequest";
ALTER TABLE "new_AccessRequest" RENAME TO "AccessRequest";
CREATE UNIQUE INDEX "AccessRequest_uid_key" ON "AccessRequest"("uid");
CREATE INDEX "AccessRequest_profileId_memberId_idx" ON "AccessRequest"("profileId", "memberId");
CREATE INDEX "AccessRequest_status_idx" ON "AccessRequest"("status");

CREATE TABLE "new_InboxItem" (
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
    "createdAt" BIGINT NOT NULL,
    "readAt" BIGINT
);
INSERT INTO "new_InboxItem" ("id", "uid", "memberId", "kind", "messageId", "taskId", "requestId", "conversationId", "subjectType", "subjectId", "actorId", "createdAt", "readAt") SELECT "id", "uid", "memberId", "kind", "messageId", "taskId", "requestId", "conversationId", "subjectType", "subjectId", "actorId", "createdAt", "readAt" FROM "InboxItem";
DROP TABLE "InboxItem";
ALTER TABLE "new_InboxItem" RENAME TO "InboxItem";
CREATE UNIQUE INDEX "InboxItem_uid_key" ON "InboxItem"("uid");
CREATE INDEX "InboxItem_memberId_readAt_idx" ON "InboxItem"("memberId", "readAt");
CREATE INDEX "InboxItem_memberId_createdAt_idx" ON "InboxItem"("memberId", "createdAt");

CREATE TABLE "new_TeamFile" (
    "uid" TEXT NOT NULL PRIMARY KEY,
    "uploaderId" INTEGER,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "messageId" INTEGER,
    "createdAt" BIGINT NOT NULL
);
INSERT INTO "new_TeamFile" ("uid", "uploaderId", "name", "mime", "size", "messageId", "createdAt") SELECT "uid", "uploaderId", "name", "mime", "size", "messageId", "createdAt" FROM "TeamFile";
DROP TABLE "TeamFile";
ALTER TABLE "new_TeamFile" RENAME TO "TeamFile";
CREATE INDEX "TeamFile_messageId_idx" ON "TeamFile"("messageId");
