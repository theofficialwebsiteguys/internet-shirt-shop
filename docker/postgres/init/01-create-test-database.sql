-- Runs once when the Docker volume is first created.
-- A separate database keeps automated test data away from local development data.
CREATE DATABASE iss_test OWNER iss;
