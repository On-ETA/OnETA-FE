package com.oneta.app

import android.location.Address
import android.location.Geocoder
import android.os.Build
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import java.util.Locale
import java.util.concurrent.Executors

private const val MODULE_NAME = "OnetaGeocoder"

class OnetaGeocoderPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      if (name == MODULE_NAME) OnetaGeocoderModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
        MODULE_NAME to ReactModuleInfo(
            name = MODULE_NAME,
            className = OnetaGeocoderModule::class.java.name,
            canOverrideExistingModule = false,
            needsEagerInit = false,
            isCxxModule = false,
            isTurboModule = false,
        ),
    )
  }
}

internal class OnetaGeocoderModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
  private val executor = Executors.newSingleThreadExecutor()

  override fun getName() = MODULE_NAME

  override fun invalidate() {
    executor.shutdownNow()
    super.invalidate()
  }

  @ReactMethod
  fun reverseGeocode(latitude: Double, longitude: Double, promise: Promise) {
    if (latitude !in -90.0..90.0 || longitude !in -180.0..180.0) {
      promise.reject("INVALID_COORDINATES", "위치 좌표가 올바르지 않습니다.")
      return
    }

    // The supplied coordinates come from a map tap, so no device location is read.
    queryAddresses(
        promise,
        "선택한 위치의 주소를 찾지 못했습니다.",
        query = { it.getFromLocation(latitude, longitude, 5) },
        queryAsync = { geocoder, listener -> geocoder.getFromLocation(latitude, longitude, 5, listener) },
    )
  }

  @ReactMethod
  fun geocode(keyword: String, promise: Promise) {
    queryAddresses(
        promise,
        "입력한 주소의 위치를 찾지 못했습니다.",
        query = { it.getFromLocationName(keyword, 5) },
        queryAsync = { geocoder, listener -> geocoder.getFromLocationName(keyword, 5, listener) },
    )
  }

  private fun queryAddresses(
      promise: Promise,
      failureMessage: String,
      query: (Geocoder) -> List<Address>?,
      queryAsync: (Geocoder, Geocoder.GeocodeListener) -> Unit,
  ) {
    if (!Geocoder.isPresent()) {
      promise.reject("GEOCODER_UNAVAILABLE", "주소 조회를 사용할 수 없습니다.")
      return
    }

    val geocoder = Geocoder(context, Locale.KOREA)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      try {
        queryAsync(geocoder, object : Geocoder.GeocodeListener {
          override fun onGeocode(addresses: MutableList<Address>) = resolveAddresses(addresses, promise)

          override fun onError(errorMessage: String?) {
            promise.reject("GEOCODER_FAILED", failureMessage)
          }
        })
      } catch (error: Exception) {
        promise.reject("GEOCODER_FAILED", failureMessage, error)
      }
    } else {
      executor.execute {
        try {
          resolveAddresses(query(geocoder).orEmpty(), promise)
        } catch (error: Exception) {
          promise.reject("GEOCODER_FAILED", failureMessage, error)
        }
      }
    }
  }

  private fun resolveAddresses(addresses: List<Address>, promise: Promise) {
    val results = Arguments.createArray()
    for (address in addresses) {
      results.pushMap(Arguments.createMap().apply {
        putString("region", address.adminArea)
        putString("subregion", address.subAdminArea)
        putString("city", address.locality)
        putString("district", address.subLocality)
        putString("street", address.thoroughfare)
        putString("streetNumber", address.subThoroughfare)
        putString("name", address.featureName)
        if (address.hasLatitude() && address.hasLongitude()) {
          putDouble("latitude", address.latitude)
          putDouble("longitude", address.longitude)
        }
        putString(
            "formattedAddress",
            (0..address.maxAddressLineIndex).mapNotNull(address::getAddressLine).joinToString(" "),
        )
      })
    }
    promise.resolve(results)
  }
}
