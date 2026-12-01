-- Sample data for demos and the IS 402 "populates the database" requirement.
-- Never put real beneficiary data here.
INSERT INTO app_user (email, role) VALUES
  ('admin@example.org', 'admin'),
  ('editor@example.org', 'editor'),
  ('field@example.org', 'field')
ON CONFLICT (email) DO NOTHING;
