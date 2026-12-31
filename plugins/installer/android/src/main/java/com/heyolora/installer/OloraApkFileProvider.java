package com.heyolora.installer;

import androidx.core.content.FileProvider;

/** A FileProvider of our own. Declaring androidx.core.content.FileProvider directly clashes with the provider Capacitor's app manifest already declares (same name, different authority), which breaks the manifest merge. */
public class OloraApkFileProvider extends FileProvider {}
