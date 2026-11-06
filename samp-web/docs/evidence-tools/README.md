# Evidence tools

Scripts that derived the digests recorded in [../NATIVE_EVIDENCE.md](../NATIVE_EVIDENCE.md). They were copied unchanged from the deleted
dossiers (file name = dossier short name + `--` + original name). They read `GTA San Andreas/gta_sa.exe` or `samp.dll` read-only
(never execute those) and some read dumps that no longer exist, so use them as the method reference: digests are `hashlib.sha256`
over the raw bytes of a VA range, with `raw offset = VA - 0x400C00` in `.text`.
