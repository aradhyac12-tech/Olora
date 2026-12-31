package com.heyolora.passkey;

import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException;
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException;
import androidx.credentials.exceptions.CreateCredentialUnsupportedException;
import androidx.credentials.exceptions.GetCredentialUnsupportedException;
import androidx.credentials.exceptions.domerrors.InvalidStateError;
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Passes the server's WebAuthn request to Android's Credential Manager and returns its answer, both as JSON.
 * Android allows this only when https://(the passkey domain)/.well-known/assetlinks.json names this app's signing key.
 * Error codes understood by web/signin.js: CANCELLED, EXISTS, NONE, UNSUPPORTED, DOMAIN, FAILED.
 */
@CapacitorPlugin(name = "OloraPasskey")
public class OloraPasskeyPlugin extends Plugin {

    @PluginMethod
    public void create(PluginCall call) {
        String json = call.getString("requestJson");
        if (json == null) {
            call.reject("requestJson is missing", "FAILED");
            return;
        }
        try {
            CredentialManager.create(getContext()).createCredentialAsync(
                getActivity(),
                new CreatePublicKeyCredentialRequest(json),
                new CancellationSignal(),
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                    @Override
                    public void onResult(CreateCredentialResponse result) {
                        if (result instanceof CreatePublicKeyCredentialResponse) {
                            answer(call, ((CreatePublicKeyCredentialResponse) result).getRegistrationResponseJson());
                        } else {
                            call.reject("Unexpected credential", "FAILED");
                        }
                    }

                    @Override
                    public void onError(CreateCredentialException e) {
                        String code = "FAILED";
                        if (e instanceof CreateCredentialCancellationException) code = "CANCELLED";
                        else if (e instanceof CreatePublicKeyCredentialDomException
                            && ((CreatePublicKeyCredentialDomException) e).getDomError() instanceof InvalidStateError) code = "EXISTS";
                        else if (e instanceof CreateCredentialProviderConfigurationException || e instanceof CreateCredentialUnsupportedException) code = "UNSUPPORTED";
                        else code = domain(e.getMessage());
                        call.reject(String.valueOf(e.getMessage()), code);
                    }
                });
        } catch (RuntimeException e) {
            call.reject(String.valueOf(e.getMessage()), "FAILED");
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        String json = call.getString("requestJson");
        if (json == null) {
            call.reject("requestJson is missing", "FAILED");
            return;
        }
        try {
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetPublicKeyCredentialOption(json))
                .build();
            CredentialManager.create(getContext()).getCredentialAsync(
                getActivity(),
                request,
                new CancellationSignal(),
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse result) {
                        Credential credential = result.getCredential();
                        if (credential instanceof PublicKeyCredential) {
                            answer(call, ((PublicKeyCredential) credential).getAuthenticationResponseJson());
                        } else {
                            call.reject("Unexpected credential", "FAILED");
                        }
                    }

                    @Override
                    public void onError(GetCredentialException e) {
                        String code = "FAILED";
                        if (e instanceof GetCredentialCancellationException) code = "CANCELLED";
                        else if (e instanceof NoCredentialException) code = "NONE";
                        else if (e instanceof GetCredentialProviderConfigurationException || e instanceof GetCredentialUnsupportedException) code = "UNSUPPORTED";
                        else code = domain(e.getMessage());
                        call.reject(String.valueOf(e.getMessage()), code);
                    }
                });
        } catch (RuntimeException e) {
            call.reject(String.valueOf(e.getMessage()), "FAILED");
        }
    }

    /** Android refuses when the website does not name this app's signing key in assetlinks.json. */
    private static String domain(String message) {
        String m = message == null ? "" : message.toLowerCase();
        return m.contains("rp id") || m.contains("cannot be validated") || m.contains("assetlinks") || m.contains("asset links") || m.contains("securityerror") || m.contains("not associated") ? "DOMAIN" : "FAILED";
    }

    private static void answer(PluginCall call, String json) {
        JSObject result = new JSObject();
        result.put("responseJson", json);
        call.resolve(result);
    }
}
