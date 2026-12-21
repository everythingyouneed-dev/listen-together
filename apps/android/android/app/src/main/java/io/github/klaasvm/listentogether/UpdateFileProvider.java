package io.github.klaasvm.listentogether;

import androidx.core.content.FileProvider;

/**
 * Hands the downloaded update APK (cache/updates/) to Android's installer.
 * Its own class, so it never clashes with a FileProvider of a library.
 */
public class UpdateFileProvider extends FileProvider {
    public UpdateFileProvider() {
        super(R.xml.update_paths);
    }
}
