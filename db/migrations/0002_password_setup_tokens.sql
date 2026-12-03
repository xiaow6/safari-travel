-- Schema version 2: one-time password setup links (DBState.passwordSetupTokens).
select safiri_create_collection('passwordSetupTokens', 'password_setup_tokens');
