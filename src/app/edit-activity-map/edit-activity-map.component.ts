/**
 * @author Edgar Butwilowski
 * @copyright Copyright (c) Geoinformation Winterthur. All rights reserved.
 *
 * Component for drawing and editing a roadwork activity perimeter on an OpenLayers map.
 * - Shows base layers, existing needs (requirements) and the current activity.
 * - Lets users draw a new polygon, modify an existing one, or copy from an existing need.
 * - Persists geometry back to the backend and maintains related "needs of activity".
 *
 * Notes:
 * - Uses Swiss projected CRS EPSG:2056 (LV95); proj4 definition registered at runtime.
 * - Screenshot capture stores a PNG data URL (via html2canvas) in StorageService.
 */
import { Component, Input, OnInit, OnChanges, SimpleChanges, ViewChild, ElementRef } from '@angular/core';
import Map from 'ol/Map';
import Feature from 'ol/Feature';
import { Geometry, Point, Polygon } from 'ol/geom';
import Tile from 'ol/layer/Tile';
import View from 'ol/View';
import { EventsKey } from 'ol/events';
import { unByKey } from 'ol/Observable';
import TileWMS from 'ol/source/TileWMS';
import XYZ from 'ol/source/XYZ';
import VectorSource from 'ol/source/Vector';
import Draw from 'ol/interaction/Draw';
import Modify from 'ol/interaction/Modify';
import Snap from 'ol/interaction/Snap';
import VectorLayer from 'ol/layer/Vector';
import { Extent } from 'ol/extent';
import Style from 'ol/style/Style';
import Fill from 'ol/style/Fill';
import Stroke from 'ol/style/Stroke';
import Circle from 'ol/style/Circle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { register } from 'ol/proj/proj4';
import proj4 from 'proj4';
import { Projection, get as getProjection } from 'ol/proj.js';
import { RoadworkPolygon } from 'src/model/road-work-polygon';
import { RoadWorkActivityFeature } from 'src/model/road-work-activity-feature';
import { RoadWorkActivityService } from 'src/services/roadwork-activity.service';
import { ErrorMessageEvaluation } from 'src/helper/error-message-evaluation';
import { RoadWorkNeedService } from 'src/services/roadwork-need.service';
import { RoadWorkNeedFeature } from 'src/model/road-work-need-feature';
import { NeedsOfActivityService } from 'src/services/needs-of-activity.service';
import { ManagementAreaService } from 'src/services/management-area.service';
import { Address } from 'src/model/address';
import { AddressService } from 'src/services/address.service';
import html2canvas from 'html2canvas';
import { StorageService } from 'src/services/storage.service';
import { fromLonLat } from 'ol/proj';
import { forkJoin, of } from 'rxjs';
import BaseLayer from 'ol/layer/Base';
import { BaseLayerName, BaseLayers, MapBaseLayerService } from 'src/services/map-base-layer.service';

@Component({
  selector: 'app-edit-activity-map',
  templateUrl: './edit-activity-map.component.html',
  styleUrls: ['./edit-activity-map.component.css']
})
export class EditActivityMapComponent implements OnInit, OnChanges {

  /** Host element reference for the OL map (target div). */
  @ViewChild('edit_activity_map', { static: true }) edit_activity_map!: ElementRef;
  /** Last captured map image as data URL (PNG base64). */
  imageDataUrl: string | null = null;
  
  /** The activity feature to display/edit; provided by parent. */
  @Input()
  roadWorkActivityFeat?: RoadWorkActivityFeature;

  /** Optional filter/year context for needs reloading. */
  chosenYear?: number;
  showAllRequirements = false;
  private mapInitialized = false;
  private referenceActivityLayer?: VectorLayer<VectorSource>;
  private referenceActivitiesRequestId = 0;
  referenceActivitySource: VectorSource = new VectorSource();
  private needsRequestId = 0;

  /** UI flags indicating current editing mode. */
  isInDrawNewMode: boolean = false;
  isDrawNewFinished: boolean = true;
  isInModifyExistingMode: boolean = false;

  /** OpenLayers map instance (created in initializeMap). */
  map: Map = new Map();

  /** Base map layers (only one visible at a time). */
  baseLayers!: BaseLayers;

  /** Currently selected base layer key. */
  selectedBaseLayer: BaseLayerName = 'stadtplan';  

  /** Address search results and input string for geocoding/zoom. */
  addresses: Address[] = [];
  addressSearchString: string = "";

  /** Geometry-copy mode and all selectable perimeters at the last map click. */
  isInCopyExistingMode = false;
  copyCandidates: Feature<Polygon>[] = [];
  private copyClickKey?: EventsKey;

  /** Layers & sources: needs layer, user-draw/edit layers, activity layer. */
  roadWorkNeedLayer!: VectorLayer<VectorSource<Geometry>>;
  userDrawSource: VectorSource = new VectorSource();
  userModifyVerticesSource: VectorSource = new VectorSource();
  roadWorkActivitySource: VectorSource = new VectorSource();
  roadWorkNeedSource: VectorSource = new VectorSource();

  /** User drawing & editing interactions. */
  polygonDraw?: Draw;
  polygonModify?: Modify;
  polygonSnap?: Snap;

  /** Shared service state: needs currently shown/linked to the activity. */
  public needsOfActivityService: NeedsOfActivityService;
  /** Cache of needs currently rendered on the map. */
  needsOnMap: RoadWorkNeedFeature[] = [];

  /** Injected services for persistence, lookups, notifications, and storage. */
  private roadWorkActivityService: RoadWorkActivityService;
  private addressService: AddressService;
  private snackBar: MatSnackBar;
  private roadWorkNeedService: RoadWorkNeedService;
  private managementAreaService: ManagementAreaService;
  private storageService: StorageService;

  public constructor(snackBar: MatSnackBar,
    roadWorkActivityService: RoadWorkActivityService,
    needsOfActivityService: NeedsOfActivityService,
    roadWorkNeedService: RoadWorkNeedService,
    managementAreaService: ManagementAreaService,
    addressService: AddressService,
    storageService: StorageService,
    private mapBaseLayerService: MapBaseLayerService) {
    this.roadWorkActivityService = roadWorkActivityService;
    this.roadWorkNeedService = roadWorkNeedService;
    this.needsOfActivityService = needsOfActivityService;
    this.managementAreaService = managementAreaService;
    this.addressService = addressService;
    this.storageService = storageService;
    this.snackBar = snackBar;    
  }

  /** Add responsive resize handler; map is set up in ngAfterViewInit. */
  ngOnInit() {
    addEventListener("resize", this.resizeMap);
  }

  /** Keep references limited to creation and explicit geometry-copy mode. */
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['roadWorkActivityFeat'] && this.mapInitialized) {
      this.updateReferenceVisibility();
      this._reloadRoadworkNeeds(true);
      this._reloadReferenceActivities();
    }
  }

  private updateReferenceVisibility(): void {
    const showReferences = !this.roadWorkActivityFeat?.properties?.uuid || this.isInCopyExistingMode;
    this.showAllRequirements = showReferences;
    this.referenceActivityLayer?.setVisible(showReferences);
    if (!showReferences) {
      ++this.referenceActivitiesRequestId;
      this.referenceActivitySource.clear();
    }
  }

  /**
   * After the view is ready:
   * - Register EPSG:2056 projection.
   * - Build the map, sources, layers and interactions.
   * - Capture map images on move end (stored in StorageService).
   */
  ngAfterViewInit() {
    proj4.defs("EPSG:2056", "+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs");
    register(proj4);
    this.initializeMap();
    this.resizeMap();     

    this.map.on('moveend', () => {
      this.captureMap();
    });
 
  }

  /**
   * Remove global listeners on destroy.
   * Note: `removeEventListener("addfeature", ...)` targets the window, not the
   * VectorSource—left as-is to preserve behavior; actual subscription removal is
   * handled via `this.userDrawSource.off` patterns elsewhere.
   */
  ngOnDestroy() {
    removeEventListener("resize", this.resizeMap);
    removeEventListener("addfeature", this.addFeatureFinished);
    this.clearCopySelection();
    // this.map.destroy();
  }

  /**
   * Create sources, layers, styles, interactions and the map view.
   * Also attaches listeners to update vertex helper points while drawing.
   */
  initializeMap() {

    /** Helper: determines if an activity is finished (affects stroke dash style). */
    function isRoadWorkActFinished(feature: any): boolean {
      let status: string = feature.get('status');
      let dateSksReal = feature.get('dateSksReal');
      if (status === 'coordinated' && (dateSksReal || feature.get('hasSksHistory')))
        return true;
      return false;
    }

    /** Style for the activity perimeter (solid if finished, dashed otherwise). */
    function roadWorkActivityLayerStyleFunc(feature: any) {
      let roadWorkActivityLayerStyle: Style = new Style({
        fill: new Fill({
          color: 'rgba(147, 227, 255, 0.1)'
        }),
        stroke: new Stroke({
          color: "rgba(147, 227, 255, 1.0)",
          width: 2,
          lineDash: isRoadWorkActFinished(feature) ? [] : [6, 6]
        })
      });
      return [roadWorkActivityLayerStyle];
    }

    this.roadWorkActivitySource = new VectorSource({ wrapX: false });
    let roadWorkActivityLayer = new VectorLayer({
      source: this.roadWorkActivitySource,
      style: roadWorkActivityLayerStyleFunc
    });

    /** Style for needs polygons (dashed when in "requirement" status). */
    function roadWorkNeedLayerStyleFunc(feature: any) {
      let roadWorkNeedLayerStyle: Style = new Style({
        fill: new Fill({
          color: 'rgba(149, 35, 210, 0.1)'
        }),
        stroke: new Stroke({
          color: "rgba(149, 35, 210, 1.0)",
          width: 2,
          lineDash: feature.get('status') === "requirement" ? [6, 6] : []
        })
      });
      return [roadWorkNeedLayerStyle];
    }

    // Reference perimeters remain separate from the editable current activity.
    this.referenceActivitySource = new VectorSource({ wrapX: false });
    this.referenceActivityLayer = new VectorLayer({
      source: this.referenceActivitySource,
      style: new Style({
        fill: new Fill({ color: 'rgba(140, 35, 205, 0.05)' }),
        stroke: new Stroke({ color: 'rgba(140, 35, 205, 0.85)', width: 2 })
      })
    });

    this.roadWorkNeedSource = new VectorSource({ wrapX: false });
    this.roadWorkNeedLayer = new VectorLayer({
      source: this.roadWorkNeedSource,
      style: roadWorkNeedLayerStyleFunc
    });

    /** Style for user-drawn geometry (red fill/stroke for clarity). */
    let userDrawLayerStyle: Style = new Style({
      fill: new Fill({
        color: 'rgba(255, 0, 0,0.4)'
      }),
      stroke: new Stroke({
        color: 'rgba(255, 0, 0,1.0)'
      })
    });

    this.userDrawSource = new VectorSource({ wrapX: false });
    let userDrawLayer = new VectorLayer({
      source: this.userDrawSource,
      style: userDrawLayerStyle
    });

    /** Style for temporary vertex points shown during modify operations. */
    const modifyVerticesStyle = new Style({
      image: new Circle({
        radius: 5,
        fill: new Fill({
          color: 'rgba(255, 255, 255, 0.8)',
        }),
        stroke: new Stroke({
          color: '#ffcc33',
          width: 2,
        }),
      }),
      fill: new Fill({
        color: 'rgba(255, 255, 255, 0.2)',
      }),
      stroke: new Stroke({
        color: '#ffcc33',
        width: 2,
      }),
    });

    this.userModifyVerticesSource = new VectorSource({ wrapX: false });
    let userModifyVerticesLayer = new VectorLayer({
      source: this.userModifyVerticesSource,
      style: modifyVerticesStyle
    });

    /**
     * While the user is drawing a polygon, continuously extract its vertices
     * into a dedicated point layer to give visual handles.
     */
    this.userDrawSource.on('change', () => {
      if (this.roadWorkActivityFeat) {
        const userDrawFeatures: Feature<Polygon>[] =
          this.userDrawSource.getFeatures() as Feature<Polygon>[];
        if (userDrawFeatures && userDrawFeatures.length != 0) {
          const modifyVertices: Feature[] = this.getPointsOfPoly(userDrawFeatures[0]);
          this.userModifyVerticesSource.clear();
          this.userModifyVerticesSource.addFeatures(modifyVertices);
        }
      }
    });

    // this.map = new EditableMap("edit_activity_map");

    /** Use Swiss LV95 projection; "getProjection" resolves by code. */
    const epsg2056Proj: Projection = getProjection('EPSG:2056') as Projection;


    this.baseLayers = this.mapBaseLayerService.createBaseLayers();

    this.map = new Map({
      target: 'edit_activity_map',
      layers: [
         ...this.mapBaseLayerService.asArray(this.baseLayers),
        this.referenceActivityLayer,
        this.roadWorkNeedLayer,
        roadWorkActivityLayer,
        userDrawLayer,
        userModifyVerticesLayer
      ],
      view: new View({
        projection: epsg2056Proj,
        center: [2697567.0, 1262079.0],
        zoom: 14
      })
    });

    /** Polygon drawing interaction for creating a new activity geometry. */
    this.polygonDraw = new Draw({
      source: this.userDrawSource,
      type: "Polygon",
    });

    /**
     * Handler that runs after the first feature has been drawn:
     * - Leaves draw mode and removes the draw interaction (after a short delay).
     * - Sets flags to indicate draw completion.
     */
    this.addFeatureFinished = () => {
      if (this.userDrawSource.getState() === 'ready') {
        this.isInDrawNewMode = true;
        this.isDrawNewFinished = true;
        setTimeout(() => {
          if (this.polygonDraw !== undefined)
            this.map.removeInteraction(this.polygonDraw);
        }, 20);
        // this.endEditing();
      }
    }

    /** Connect the "feature added" signal to the above handler. */
    this.userDrawSource.on('addfeature', this.addFeatureFinished);

    /** Initial load of needs and activity geometry onto the map. */
    this.mapInitialized = true;
    this.updateReferenceVisibility();
    this._reloadRoadworkNeeds(true);
    this._reloadReferenceActivities();
  }

  /**
   * Switch between base layers.
   */
  setBaseLayer(layerName: BaseLayerName): void {
    this.selectedBaseLayer = layerName;
    this.mapBaseLayerService.setVisibleBaseLayer(this.baseLayers, layerName);
    this.map.render();
  }

  /** Year filter changed (if used) → reload needs; keep current extent. */
  onChangeYear() {
    this._reloadRoadworkNeeds(false);
  }

  /**
   * Persist the currently drawn polygon:
   * - Copies geometry from the draw layer into the activity feature.
   * - Ensures management area consistency via a server call.
   * - Updates the activity in the backend, refreshes related needs,
   *   and shows a snackbar on success or error.
   */
  sendGeometry() {
    if (this.roadWorkActivityFeat != undefined) {
      let features = this.userDrawSource.getFeatures();
      let feature1 = features[0];
      let geom: Polygon = feature1.getGeometry() as Polygon;
      this.roadWorkActivityFeat.geometry = RoadworkPolygon.convertFromOlPolygon(geom);
      this._putRoadworksOnMap(false);
      if (this.roadWorkActivityFeat.properties.uuid) {
        this.managementAreaService.getIntersectingManagementArea(this.roadWorkActivityFeat.geometry)
          .subscribe({
            next: (managementArea) => {
              if (managementArea) {
                this.roadWorkActivityService
                  .updateRoadWorkActivity(this.roadWorkActivityFeat)
                  .subscribe({
                    next: (roadWorkActivityFeature) => {
                      if (roadWorkActivityFeature) {
                        ErrorMessageEvaluation._evaluateErrorMessage(roadWorkActivityFeature);
                        if (roadWorkActivityFeature.errorMessage !== "") {
                          this.snackBar.open(roadWorkActivityFeature.errorMessage, "", {
                            duration: 4000
                          });
                        } else {
                          if (this.roadWorkActivityFeat) {
                            this.roadWorkActivityFeat = roadWorkActivityFeature;
                            if (roadWorkActivityFeature.properties.roadWorkNeedsUuids.length !== 0) {
                              this.roadWorkNeedService.getRoadWorkNeeds({
                              	ids: roadWorkActivityFeature.properties.roadWorkNeedsUuids
                              }).subscribe({
                                  next: (roadWorkNeeds) => {
                                    let assignedRoadWorkNeeds: RoadWorkNeedFeature[] = [];
                                    let registeredRoadWorkNeeds: RoadWorkNeedFeature[] = [];
                                    for (let roadWorkNeed of roadWorkNeeds) {
                                      if (roadWorkNeed.properties.activityRelationType === "assignedneed") {
                                        assignedRoadWorkNeeds.push(roadWorkNeed);
                                      } else if (roadWorkNeed.properties.activityRelationType === "registeredneed") {
                                        registeredRoadWorkNeeds.push(roadWorkNeed);
                                      }
                                    }
                                    this.needsOfActivityService.assignedRoadWorkNeeds = assignedRoadWorkNeeds;
                                    this.needsOfActivityService.registeredRoadWorkNeeds = registeredRoadWorkNeeds;
                                  },
                                  error: (error) => {
                                  }
                                });
                            }
                            this.needsOfActivityService.updateIntersectingRoadWorkNeeds(roadWorkActivityFeature.properties.uuid);
                            this.snackBar.open("Vorhabengeometrie ist gespeichert", "", {
                              duration: 4000,
                            });
                          }
                        }
                      }
                    },
                    error: (error) => {
                    }
                  });
              }
            },
            error: (error) => {
            }
          });
      }
    }
  }

  /** Enter "draw a new polygon" mode. Clears previous draft. */
  drawNew() {
    this.userDrawSource.clear();
    if (this.polygonDraw !== undefined) {
      this.map.addInteraction(this.polygonDraw);
      this.isInDrawNewMode = true;
      this.isDrawNewFinished = false;
    }
  }

  /**
   * Enter "modify existing polygon" mode:
   * - Seeds the draw source with the current activity geometry.
   * - Enables Modify and Snap interactions for vertex editing.
   * - Shows helper point features at each vertex.
   */
  modifyExisting() {
    if (this.userDrawSource && this.roadWorkActivityFeat) {
      this.userDrawSource.clear();

      let poly: Polygon = RoadworkPolygon.convertToOlPoly(this.roadWorkActivityFeat.geometry);
      let feat: Feature = new Feature();
      feat.setGeometry(poly);
      this.userDrawSource.addFeature(feat);

      this.polygonModify = new Modify({
        source: this.userDrawSource
      });
      this.map.addInteraction(this.polygonModify);

      this.polygonSnap = new Snap({
        source: this.userDrawSource
      });
      this.map.addInteraction(this.polygonSnap);

      const modifyVertices: Feature[] = this.getPointsOfPoly(feat);
      this.userModifyVerticesSource.clear();
      this.userModifyVerticesSource.addFeatures(modifyVertices);

      this.isInModifyExistingMode = true;
    }
  }

  /**
   * Exit any editing/copy mode; optionally save the draft geometry.
   * - Removes interactions and clears helper/draft sources.
   * @param status "save" to persist via sendGeometry; any other value discards.
   */
  endEditing(status: string) {
    this.isInDrawNewMode = false;
    this.isInModifyExistingMode = false;

    if (this.isInCopyExistingMode) {
      this.isInCopyExistingMode = false;
      this.updateReferenceVisibility();
      this._reloadRoadworkNeeds(false);
      this.clearCopySelection();
    }

    if (status == "save")
      this.sendGeometry();
    if (this.polygonDraw !== undefined)
      this.map.removeInteraction(this.polygonDraw);
    if (this.polygonModify !== undefined)
      this.map.removeInteraction(this.polygonModify);
    if (this.polygonSnap !== undefined)
      this.map.removeInteraction(this.polygonSnap);

    this.userDrawSource.clear();
    this.userModifyVerticesSource.clear();
  }

  /** Enable geometry copy from any visible need or reference activity. */
  copyExisting() {
    if (this.isInCopyExistingMode) return;
    this.isInCopyExistingMode = true;
    this.copyCandidates = [];
    this.updateReferenceVisibility();
    this._reloadRoadworkNeeds(false);
    this._reloadReferenceActivities();
    this.userDrawSource.clear();

    // Collect every hit, including polygons hidden underneath another polygon.
    // Do not let the render order choose the geometry or save an ambiguous hit.
    this.copyClickKey = this.map.on('singleclick', event => {
      this.findCopyCandidates(event.pixel);
    });
  }

  private findCopyCandidates(pixel: number[]): void {
    if (!this.isInCopyExistingMode) return;
    const hits = this.map.getFeaturesAtPixel(pixel, {
      layerFilter: layer => layer === this.roadWorkNeedLayer || layer === this.referenceActivityLayer,
      hitTolerance: 5
    });
    const polygons = hits.filter((hit): hit is Feature<Polygon> =>
      hit instanceof Feature && hit.getGeometry() instanceof Polygon);
    this.copyCandidates = Array.from(new Set(polygons))
      .sort((a, b) => this.copyCandidateArea(a) - this.copyCandidateArea(b));
  }

  copyCandidateArea(feature: Feature<Polygon>): number {
    // The map and polygons use LV95 (metres), so the result is in square metres.
    return feature.getGeometry()?.getArea() ?? 0;
  }

  /** Only an explicit choice copies and saves the selected polygon. */
  copyCandidate(feature: Feature<Polygon>): void {
    if (!this.isInCopyExistingMode || !this.copyCandidates.includes(feature)) return;
    const polygon = feature.getGeometry();
    if (!polygon || !this.roadWorkActivityFeat?.properties?.isEditingAllowed) return;

    const cloned = polygon.clone();
    this.userDrawSource.clear();
    this.userDrawSource.addFeature(new Feature({ geometry: cloned }));
    this.roadWorkActivityFeat.geometry = RoadworkPolygon.convertFromOlPolygon(cloned);
    this.endEditing('save');
  }

  private clearCopySelection(): void {
    this.copyCandidates = [];
    if (this.copyClickKey) {
      unByKey(this.copyClickKey);
      this.copyClickKey = undefined;
    }
  }

  /** Refresh suggestion list of addresses for the current search string. */
  refreshAddressList() {
    this.addressService.getAddressList(this.addressSearchString)
      .subscribe({
        next: (addressList) => {
          if (addressList)
            this.addresses = addressList;
        },
        error: (error) => {
        }
      });
  }

  /**
   * Zoom to the map coordinates of the address that exactly matches the search string.
   * Uses a high zoom level (18) to focus on the parcel/street detail.
   */
  zoomToAddress() {
    let chosenAddress: Address = new Address();
    for (let address of this.addresses) {
      if (address.address == this.addressSearchString) {
        chosenAddress = address;
        break;
      }
    }
    if (chosenAddress.x && chosenAddress.y) {
      this.map.getView().setCenter([chosenAddress.x, chosenAddress.y]);
      this.map.getView().setZoom(18);
    }
  }

  /**
   * Load needs to display on the map.
   * - First loads all "requirement" needs (status code filter).
   * - If the current activity is not finished, loads its linked needs explicitly.
   * - Finally calls `_putRoadworksOnMap` to redraw layers and optionally fit view.
   */
  private _reloadRoadworkNeeds(refreshExtent: boolean) {
    const requestId = ++this.needsRequestId;
    const linkedIds = this.roadWorkActivityFeat?.properties?.roadWorkNeedsUuids || [];
    const linked$ = linkedIds.length
      ? this.roadWorkNeedService.getRoadWorkNeeds({ ids: linkedIds })
      : of([] as RoadWorkNeedFeature[]);
    const requirements$ = this.showAllRequirements
      ? this.roadWorkNeedService.getRoadWorkNeeds()
      : of([] as RoadWorkNeedFeature[]);

    forkJoin([linked$, requirements$]).subscribe({
      next: ([linked, requirements]) => {
        if (requestId !== this.needsRequestId) return;
        const byId = new globalThis.Map<string, RoadWorkNeedFeature>();
        for (const need of [...requirements, ...linked]) {
          const id = need.properties.uuid;
          if (id) byId.set(id, need);
        }
        this.needsOnMap = Array.from(byId.values());
        this._putRoadworksOnMap(refreshExtent);
      },
      error: (error) => console.error('Could not load roadwork needs for map', error)
    });
  }

  toggleAllRequirements(): void {
    this.showAllRequirements = !this.showAllRequirements;
    this._reloadRoadworkNeeds(false);
  }

  /** Load existing Bauvorhaben as read-only reference polygons. */
  private _reloadReferenceActivities(): void {
    if (this.roadWorkActivityFeat?.properties?.uuid && !this.isInCopyExistingMode) {
      ++this.referenceActivitiesRequestId;
      this.referenceActivitySource.clear();
      return;
    }
    const requestId = ++this.referenceActivitiesRequestId;
    this.roadWorkActivityService.getRoadWorkActivities({ summary: true }).subscribe({
      next: (activities) => {
        if (requestId !== this.referenceActivitiesRequestId) return;
        this.copyCandidates = [];
        this.referenceActivitySource.clear();
        for (const activity of activities) {
          if (!activity.geometry?.coordinates || activity.geometry.coordinates.length < 4) continue;
          if (activity.properties.uuid === this.roadWorkActivityFeat?.properties?.uuid) continue;
          const polygon = RoadworkPolygon.convertToOlPoly(activity.geometry);
          if (!polygon.getCoordinates()[0].every(coordinate =>
            Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1]))) continue;
          const feature = new Feature({ geometry: polygon });
          feature.set('referenceKind', 'activity');
          feature.set('referenceUuid', activity.properties.uuid);
          const number = activity.properties.roadWorkActivityNo;
          feature.set('referenceLabel', 'Bauvorhaben' + (number ? ' ' + number : '') + ': ' +
            (activity.properties.name || activity.properties.uuid));
          this.referenceActivitySource.addFeature(feature);
        }
        this.referenceActivitySource.changed();
      },
      error: (error) => console.error('Could not load reference Bauvorhaben', error)
    });
  }

  /**
   * Render needs and the current activity on their respective vector sources.
   * Optionally fit the view to the activity polygon extent.
   */
  private _putRoadworksOnMap(refreshExtent: boolean) {
    // Layer leeren, bevor wir neue Features hinzufügen:
    this.copyCandidates = [];
    this.roadWorkNeedSource.clear();
    
    let i: number = 0;
    for (let roadWorkNeedFeature of this.needsOnMap) {
      let needPoly: Polygon = RoadworkPolygon.convertToOlPoly(roadWorkNeedFeature.geometry);

      let needFeature: Feature = new Feature({
        type: "Feature",
        name: "Roadwork need",
        id: i++,
        geometry: needPoly
      });

      needFeature.set("status", roadWorkNeedFeature.properties.status);
      needFeature.set('referenceKind', 'need');
      needFeature.set('referenceUuid', roadWorkNeedFeature.properties.uuid);
      needFeature.set('referenceLabel',
        (roadWorkNeedFeature.properties.isMinorWork ? 'Kleinmassnahme: ' : 'Bedarf: ') +
        (roadWorkNeedFeature.properties.name || roadWorkNeedFeature.properties.uuid));

      this.roadWorkNeedSource.addFeature(needFeature);
    }
    this.roadWorkNeedSource.changed();

    if (this.roadWorkActivityFeat !== undefined) {
      let activityPoly: Polygon = RoadworkPolygon.convertToOlPoly(this.roadWorkActivityFeat.geometry);

      let activityFeature: Feature = new Feature({
        type: "Feature",
        name: "Roadwork activity",
        id: i++,
        geometry: activityPoly
      });

      activityFeature.set("status", this.roadWorkActivityFeat.properties.status);
      activityFeature.set("dateSksReal", this.roadWorkActivityFeat.properties.dateSksReal);
      activityFeature.set("hasSksHistory", !!this.roadWorkActivityFeat.properties.sksHistory?.length);

      this.roadWorkActivitySource.clear();
      this.roadWorkActivitySource.addFeature(activityFeature);
      this.roadWorkActivitySource.changed();

      if (refreshExtent) {
        let polyExtent: Extent = activityPoly.getExtent();
        this.setViewToPolyExtent(polyExtent);
      }
    }
  }

  /**
   * Temporarily mark the in-memory activity feature as finished.
   * This affects the style (removes dash) until persisted elsewhere.
   */
  public setRoadworkActivityFinished() {
    for (let feature of this.roadWorkActivitySource.getFeatures()) {
      let featName: string = feature.get("name");
      if (featName === "Roadwork activity") {
        feature.set("status", 'coordinated');
        feature.set("dateSksReal", new Date());
        feature.changed()
      }
    }
  }

  /** Placeholder required by earlier event handler wiring; intentionally empty. */
  private addFeatureFinished(event: any) { }

  /**
   * Resize handler: sets the map container height to half the available screen height.
   * Keeps the map usable within varying viewport sizes.
   */
  private resizeMap(event: any = null) {
    let mapElement: HTMLElement | undefined;
    mapElement = document.getElementById("edit_activity_map") as HTMLElement;
    if (mapElement && mapElement.style)
      mapElement.style.height = screen.availHeight / 2 + "px";
  }

  /**
   * Fit the map view to the extent of a polygon.
   * Creates a new View with EPSG:2056 and assigns it to the map.
   */
  private setViewToPolyExtent(polyExtent: Extent) {
    if (polyExtent && polyExtent.length >= 0 && polyExtent[0] !== Infinity) {
      const epsg2056Proj: Projection = getProjection('EPSG:2056') as Projection;
      let view = new View({
        projection: epsg2056Proj
      });
      view.fit(polyExtent);

      this.map.setView(view);
    }
  }

  /**
   * Extract vertex points from a polygon feature and return them as Point features.
   * Used to visualize editable vertices during modify operations.
   */
  private getPointsOfPoly(feature: Feature): Feature[] {
    const result: Feature[] = [];
    const geom = feature.getGeometry();
    if (geom && geom.getType() === 'Polygon') {
      const coords = (geom as Polygon).getCoordinates();
      if (coords.length != 0) {
        for (let coord of coords[0]) {
          result.push(new Feature(new Point(coord)));
        }
      }
    }
    return result;
  }

  /** Notify OpenLayers that layer collection has changed (forces re-render). */
  refresh() {
    this.map.getLayers().changed();
  }

  /**
   * Create and store a screenshot of the current map.
   * - If the visible map element is available, capture it directly.
   * - Otherwise, render a temporary off-screen map clone to capture.
   * The PNG data URL is stored under the key 'ProjectPerimeter' in StorageService.
   */
  captureMap() {
    const mapElement = document.getElementById('edit_activity_map') as HTMLElement | null;

    if (mapElement && this.map) {
      this.makeScreenshotFromElement(mapElement, this.map);
      return;
    }
    
    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.left = '-99999px';
    container.style.top = '0';
    container.style.width = '800px';
    container.style.height = '600px';
    document.body.appendChild(container);

    const baseView = this.map ? this.map.getView() : undefined;
    const baseLayers = this.map ? this.map.getLayers().getArray() : [];

    const tempMap = new Map({
      target: container,
      layers: this.cloneLayers(baseLayers),
      view: this.cloneView(baseView),
      controls: []
    });

    this.makeScreenshotFromElement(container, tempMap, () => {
      tempMap.setTarget(null as any);
      document.body.removeChild(container);
    });
  }

  /**
   * Helper to render an HTML element (map container) to a canvas and then to a PNG data URL.
   * Uses OL's `rendercomplete` to ensure layers are drawn before capturing.
   * @param element The DOM element to capture.
   * @param mapInstance The map whose render lifecycle we hook into.
   * @param afterCapture Optional callback to clean up temporary resources.
   */
  private makeScreenshotFromElement(element: HTMLElement, mapInstance: Map, afterCapture?: () => void) {
    mapInstance.once('rendercomplete', () => {
      html2canvas(element, { scale: 2, useCORS: false }).then((canvas) => {
        const dataUrl = canvas.toDataURL('image/png');
        try {
          this.storageService.save('ProjectPerimeter', dataUrl);
        } catch (error) {
          console.error(error);
        }
        afterCapture?.();
      });
      mapInstance.renderSync();
    });
  }

  /**
   * Clone the current view or create a default one (WGS84 center -> projected).
   * Note: copies center/zoom/rotation/projection; other dynamic options are omitted.
   */
  private cloneView(src?: View): View {
    if (!src) {
      return new View({
        center: fromLonLat([8.719, 47.499]),
        zoom: 13
      });
    }
    return new View({
      center: src.getCenter(),
      zoom: src.getZoom(),
      rotation: src.getRotation(),
      projection: src.getProjection()
    });
  }

  /**
   * Shallow-copy of the layer array (retains original layer instances).
   * This is sufficient for off-screen rendering in the temporary map.
   */
  private cloneLayers(srcLayers?: BaseLayer[]): BaseLayer[] {
    if (!srcLayers) return [];    
    return srcLayers.map(layer => layer);
  }

}
