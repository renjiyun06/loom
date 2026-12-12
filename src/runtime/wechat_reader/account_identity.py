"""Keep a provisioned WeChat sender identity separate from a storage folder.

The optional senderAccountId is trusted local configuration, never learned from
incoming message content or a heuristic that removes underscores from senders.
"""
from pathlib import PureWindowsPath
import re


def sender_account_id(config):
    legacy = config['accountId']
    if 'senderAccountId' not in config:
        # Older installations retain exact comparison (fail closed for folders
        # with suffixes), until the owner identity has been explicitly verified.
        return legacy
    owner = config['senderAccountId']
    if not isinstance(owner, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,199}', owner):
        raise ValueError('Invalid provisioned sender identity')
    directory = PureWindowsPath(config['accountDir']).name
    if legacy not in (directory, owner):
        raise ValueError('Sender identity does not match the configured account')
    # This only checks an explicitly provisioned binding. It does not infer the
    # identity by stripping a suffix from either the directory or a message.
    if directory != owner and not re.fullmatch(re.escape(owner) + r'_[A-Za-z0-9]{4}', directory):
        raise ValueError('Sender identity does not match the account directory')
    return owner
