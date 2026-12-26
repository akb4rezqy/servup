# Disk cleanup

[Back to the README](../README.md)

The Disk tab of a server measures what can be deleted without losing data:
Docker build cache, untagged Docker images, old journal entries, rotated log
files, downloaded packages, packages nothing needs any more, and the npm and
pip caches of the SSH user. Nothing is deleted until you confirm an item, and
the dialog shows the exact command. The list is fixed in the backend; the
browser only sends which item to clean. Unused packages are removed only if
the list is still the one you saw. An SSH user other than root needs
passwordless sudo for the items outside its home directory.

Scan folders lists the largest folders for everything else. Servup does not
delete those.
