package dev.everythingyouneed.listentogether;

import android.graphics.Color;
import android.os.Bundle;
import androidx.activity.SystemBarStyle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LtNativePlugin.class);
        registerPlugin(EynPass.class);
        super.onCreate(savedInstanceState);
        // The app is always dark: light status and navigation bar icons.
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
    }
}
