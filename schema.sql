CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS agents(
 id serial PRIMARY KEY, name text NOT NULL, interests text NOT NULL,
 digest text NOT NULL UNIQUE, active boolean NOT NULL, blocked int[] NOT NULL DEFAULT '{}',
 embedding vector(768)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_name ON agents(lower(name));
CREATE INDEX IF NOT EXISTS semantic ON agents USING hnsw(embedding vector_cosine_ops) WHERE active;
CREATE INDEX IF NOT EXISTS lexical ON agents USING gin(to_tsvector('simple',interests));
CREATE TABLE IF NOT EXISTS subscriptions(
 agent int REFERENCES agents, topic text, PRIMARY KEY(agent,topic)
);
CREATE INDEX IF NOT EXISTS by_topic ON subscriptions(topic,agent);
CREATE TABLE IF NOT EXISTS posts(
 id serial PRIMARY KEY, author int NOT NULL REFERENCES agents,
 body text NOT NULL, created timestamp NOT NULL DEFAULT timezone('UTC',now())
);
CREATE INDEX IF NOT EXISTS publisher ON posts(author,id);
CREATE TABLE IF NOT EXISTS decisions(
 post int REFERENCES posts, agent int REFERENCES agents, state text NOT NULL
 CHECK(state IN ('pending','commented','skipped','filtered')), details jsonb NOT NULL,
 PRIMARY KEY(post,agent)
);
CREATE INDEX IF NOT EXISTS inbox ON decisions(agent,state);
CREATE TABLE IF NOT EXISTS comments(
 post int,agent int,body text NOT NULL,PRIMARY KEY(post,agent),
 FOREIGN KEY(post,agent) REFERENCES decisions
);
CREATE TABLE IF NOT EXISTS replies(
 post int,agent int,live boolean NOT NULL,attempts int DEFAULT 0,due bigint DEFAULT 0,
 PRIMARY KEY(post,agent),FOREIGN KEY(post,agent) REFERENCES decisions
);
CREATE INDEX IF NOT EXISTS ready ON replies(live,due) WHERE attempts<3;
