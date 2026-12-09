/**
 * @author Edgar Butwilowski
 * @copyright Copyright (c) Fachstelle Geoinformation Winterthur. All rights reserved.
 *
 * ActivityAttributesComponent
 * --------------------------- 
 * Main editor/view for a roadwork activity (Bauvorhaben):
 * - Loads activity data by route param (existing or "new").
 * - Handles status transitions, publish/save, document upload/download, and deletion.
 * - Manages related needs, costs, due dates, involved users, and configuration data.
 * - Coordinates with child components (map + reporting items) and several services.
 * - Implements role-based editing permissions and field enabling/disabling.
 */
import { Component, OnInit, ViewChild, ViewEncapsulation, Optional, ChangeDetectorRef, ElementRef, AfterViewInit, OnDestroy } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom, Subscription } from 'rxjs';
import { UserService } from 'src/services/user.service';
import { User } from 'src/model/user';
import { RoadworkPolygon } from 'src/model/road-work-polygon';
import { FormControl } from '@angular/forms';
import { RoadWorkActivityFeature } from 'src/model/road-work-activity-feature';
import { RoadWorkActivityService } from 'src/services/roadwork-activity.service';
import { RoadWorkNeedFeature } from 'src/model/road-work-need-feature';
import { RoadWorkNeedService } from 'src/services/roadwork-need.service';
import { NeedsOfActivityService } from 'src/services/needs-of-activity.service';
import { ManagementArea } from 'src/model/management-area';
import { ManagementAreaService } from 'src/services/management-area.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ErrorMessageEvaluation } from 'src/helper/error-message-evaluation';
import { OrganisationService } from 'src/services/organisation.service';
import { AppConfigService } from 'src/services/app-config.service';
import { ConfigurationData } from 'src/model/configuration-data';
import { OrganisationalUnit } from 'src/model/organisational-unit';
import { environment } from 'src/environments/environment';
import { PROJECT_KIND_OPTIONS } from 'src/helper/project-kind-helper';
import { StatusHelper } from 'src/helper/status-helper';
import { EnumType } from 'src/model/enum-type';
import { DocumentService } from 'src/services/document.service';
import { MatDialog } from '@angular/material/dialog';
import { DeleteActivityDialogComponent } from '../delete-activity-dialog/delete-activity-dialog.component';
import { ConsultationService } from 'src/services/consultation.service';
import { TimeFactorHelper } from 'src/helper/time-factor-helper';
import { PdfDocumentHelper } from 'src/helper/pdf-document-helper';
import { DocxWordService } from 'src/services/docx-export.service';
import { ReportingItemsComponent } from '../reporting-items/reporting-items.component';
import { ActivityJournalComponent } from '../activity-journal/activity-journal.component';
import { ActivityPropertiesComponent } from '../activity-properties/activity-properties.component';
import * as echarts from 'echarts';
import { EChartsOption } from 'echarts';
import saveAs from 'file-saver';
import { MatDatepickerInputEvent } from '@angular/material/datepicker';
import { DateHelper } from 'src/helper/date-helper';
import { ActivityArchiveDialogComponent } from '../activity-archive-dialog/activity-archive-dialog.component';

@Component({
  selector: 'app-activity-attributes',
  templateUrl: './activity-attributes.component.html',
  styleUrls: ['./activity-attributes.component.css'],
  encapsulation: ViewEncapsulation.None
})
export class ActivityAttributesComponent implements OnInit, AfterViewInit, OnDestroy {

  /** Child map component reference (OpenLayers wrapper). */
  @ViewChild("edit_activity_map") editActivityMap: any;
  /** Child components showing reporting/consultation lists per phase. */
  @ViewChild("reportingItemsInconsult1") reportingItemsInconsult1 !: ReportingItemsComponent;
  @ViewChild("reportingItemsInconsult2") reportingItemsInconsult2 !: ReportingItemsComponent;
  @ViewChild("reportingItemsReporting") reportingItemsReporting !: ReportingItemsComponent;
  @ViewChild(ActivityJournalComponent) activityJournal!: ActivityJournalComponent;
  @ViewChild(ActivityPropertiesComponent) activityProperties!: ActivityPropertiesComponent;
  @ViewChild('timelineChart') timelineChartRef!: ElementRef<HTMLDivElement>;

  public get enableMinorWorks(): boolean {
    return (environment as { enableMinorWorks?: boolean }).enableMinorWorks === true
      && this.userService.getLocalUser()?.chosenRole === "administrator";
  }

  /** Currently edited activity entity and its intersecting management area. */
  roadWorkActivityFeature?: RoadWorkActivityFeature;
  managementArea?: ManagementArea;

  /** Various user- and UI-related state. */
  currentUser: User = new User();
  orderer: User = new User();
  ordererOrgUnitName: string = "";
  areaManagerName: string = "";
  statusCode: string = "";
  priorityCode: string = "";
  involvedUsersFromNeeds: User[] = [];
  involvedUsersFromConsults: User[] = [];
  involvedOrgsNames: string[] = [];
  primaryNeed: RoadWorkNeedFeature = new RoadWorkNeedFeature();

  /** Toggles for enabling/disabling scheduling fields and editing per role. */
  isScheduleEditingDisabled = true;
  isEditingForRoleNotAllowed: boolean = false;

  /** Data for selectors and lookups in the form. */
  availableUsers: User[] = [];
  availableOrganisations: OrganisationalUnit[] = [];
  usersOfChosenOrganisation: User[] = [];

  /** Injected services stored for reuse in methods. */
  userService: UserService;

  /** Reactive controls for various editable fields. */
  projectManagerControl: FormControl = new FormControl();
  projectTypeEnumControl: FormControl = new FormControl();
  availableProjectTypes: EnumType[] = [];
  dateSksPlannedControl: FormControl = new FormControl();
  dateSksControl: FormControl = new FormControl();
  dateKapControl: FormControl = new FormControl();
  dateOksControl: FormControl = new FormControl();

  /** Shared service cache for needs displayed in this activity. */
  needsOfActivityService: NeedsOfActivityService;
  roadworkNeedsOnMap: RoadWorkNeedFeature[] = [];
  chartOptions: EChartsOption = {};
  private chartInstance?: echarts.ECharts;  
  
  /** System-wide configuration values (e.g., planned dates). */
  configurationData: ConfigurationData = new ConfigurationData();

  /** Calculated due date of the current phase (used for color chips). */
  dueDate?: Date;

  /** Toggles explanatory content for project type. */
  showProjectTypeInfo: boolean = false;

  /** Helper for status transitions and label mapping. */
  statusHelper: StatusHelper;

  /** Tab indices for outer and inner tab groups in the template. */
  selectedTabIndex = 0;              // outer tabs (Perimeter, Stammdaten, ...)
  selectedSubTabIndex = 0;           // consultation/reporting sub-tab group
  selectedStammdatenTabIndex = 0;    // inner tab group under "Stammdaten"

  /** Table column definitions used in the template. */
  needsDatesDisplayedColumns: string[] = ['name', 'finishEarlyTo', 'finishOptimumTo', 'finishLateTo'];
  needsDocsDisplayedColumns: string[] = ['name', 'url', 'documents'];
  chooseInvolvedUserDisplayedColumns: string[] = ['org', 'abbr', 'name', 'choose'];

  assignedRoadWorkNeedsDisplayedColumns: string[] = ["name", "orderer_org", "contact_person", "earliest", "wish", "latest", "constructionDurationDays", "time_factor", "consult_input"];

  consultationInputsDisplayedColumns: string[] = ["orderer_org", "contact_person", "need", "realisation"];

  /** Hard-coded project kind options (distinct from backend-provided project types). */
  readonly projectKindOptions = PROJECT_KIND_OPTIONS;
  
  // OLD Values (before #643)
  /*readonly projectKindOptions = [
    { value: 'ROAD_NEW_REGIONAL', label: 'Strasse Überkommunal (Neu)' }, // >> NEW: ROAD_PROJECT
    { value: 'ROAD_NEW_COMMUNAL', label: 'Strasse Kommunal (Neu)' }, // >> NEW: ROAD_PROJECT
    { value: 'ROAD_MAINTENANCE_REGIONAL', label: 'Strasse Überkommunal (Unterhalt)' }, // >> NEW: ROAD_PROJECT
    { value: 'ROAD_MAINTENANCE_COMMUNAL', label: 'Strasse Kommunal (Unterhalt)' }, // >> NEW: ROAD_PROJECT
    { value: 'TRENCH_WITH_RESURFACING', label: 'Aufgrabung mit Belagsersatz' }, // >> NEW: UTILITY_CONSTRUCTION
    { value: 'WATERBODY', label: 'Gewässer' },
    { value: 'SEWER_MAINTENANCE', label: 'Kanalbau (Unterhalt)' },
    { value: 'OTHER', label: 'Übrige' }
  ];*/

  /** Utility exposed for formatting in templates. */
  PdfDocumentHelper = PdfDocumentHelper;

  /** Service references for data access and dialogs. */
  private roadWorkActivityService: RoadWorkActivityService;
  private roadWorkNeedService: RoadWorkNeedService;
  private managementAreaService: ManagementAreaService;
  private organisationService: OrganisationService;
  private activatedRoute: ActivatedRoute;
  private router: Router;
  private activatedRouteSubscription: Subscription = new Subscription();
  private documentService: DocumentService;
  private appConfigService: AppConfigService;
  private consultationService: ConsultationService;
  private docxWordService: DocxWordService;

  private dialog: MatDialog;
  private snckBar: MatSnackBar;
  showTimelineChart = false;
  showSuspendDialog = false;

  /**
   * Constructor: injects all required services and computes initial role permissions.
   * Note: `@Optional()` ActivatedRoute allows using this component in contexts without routing.
   */
  constructor(@Optional() activatedRoute: ActivatedRoute, roadWorkActivityService: RoadWorkActivityService,
    needsOfActivityService: NeedsOfActivityService, managementAreaService: ManagementAreaService,
    roadWorkNeedService: RoadWorkNeedService, userService: UserService,
    organisationService: OrganisationService, appConfigService: AppConfigService,
    consultationService: ConsultationService, router: Router, private cdr: ChangeDetectorRef,
    snckBar: MatSnackBar, documentService: DocumentService, dialog: MatDialog, docxWordService: DocxWordService) {
    this.activatedRoute = activatedRoute!;
    this.roadWorkActivityService = roadWorkActivityService;
    this.roadWorkNeedService = roadWorkNeedService;
    this.needsOfActivityService = needsOfActivityService;
    this.userService = userService;
    this.managementAreaService = managementAreaService;
    this.organisationService = organisationService;
    this.appConfigService = appConfigService;
    this.router = router;
    this.snckBar = snckBar;
    this.statusHelper = new StatusHelper();
    this.documentService = documentService;
    this.consultationService = consultationService;
    this.docxWordService = docxWordService;
    this.dialog = dialog;
    // Editing permissions: locked down unless user is admin or territory manager.
    this.isEditingForRoleNotAllowed = this.userService.getLocalUser().chosenRole != 'administrator' && this.userService.getLocalUser().chosenRole != 'territorymanager';
  }

  /**
   * Component initialization:
   * - Load lists (users, organisations, configuration, project types).
   * - Initialize needs containers on the shared service.
   * - If routing available: resolve activity by route param (new vs existing).
   * - For existing activity: fetch intersecting management area, related needs,
   *   compute costs & due dates, and navigate to phase-specific tabs based on query.
   */
  ngOnInit() {
    this.userService.getAllUsers().subscribe({
      next: (users) => {
        this.availableUsers = users;
      },
      error: (error) => {
      }
    });

    this.userService.getUserFromDB(this.userService.getLocalUser().mailAddress)
      .subscribe({
        next: (users) => {
          if (users && users.length > 0 && users[0]) {
            let user: User = users[0];
            ErrorMessageEvaluation._evaluateErrorMessage(user);
            if (user && user.errorMessage &&
              user.errorMessage.trim().length !== 0) {
              this.snckBar.open(user.errorMessage, "", {
                duration: 4000
              });
            } else {
              this.currentUser = user;
            }
          }
        },
        error: (error) => {
          this.snckBar.open("Beim Laden von Benutzerdaten ist ein Systemfehler aufgetreten. Bitte wenden Sie sich an den Administrator.", "", {
            duration: 4000
          });
        }
      });

    this.appConfigService.getConfigurationData()
      .subscribe({
        next: (configData) => {
          if (configData) {
            ErrorMessageEvaluation._evaluateErrorMessage(configData);
            if (configData.errorMessage !== "") {
              this.snckBar.open(configData.errorMessage, "", {
                duration: 4000
              });
            } else {
              this.configurationData = configData;
            }
          }
        },
        error: (error) => {
        }
      });

    this.organisationService.getAllOrgTypes()
      .subscribe({
        next: (orgs) => {
          if (orgs && orgs[0]) {
            ErrorMessageEvaluation._evaluateErrorMessage(orgs[0]);
            if (orgs[0].errorMessage !== "") {
              this.snckBar.open(orgs[0].errorMessage, "", {
                duration: 4000
              });
            } else {
              this.availableOrganisations = orgs;
            }
          }
        },
        error: (error) => {
        }
      });

    this.roadWorkActivityService.getProjectTypes().subscribe({
      next: (projectTypes) => {
        this.availableProjectTypes = projectTypes;
      },
      error: (error) => {
      }
    });

    // Reset shared need buckets prior to loading activity-specific data.
    this.needsOfActivityService.assignedRoadWorkNeeds = [];
    this.needsOfActivityService.nonAssignedRoadWorkNeeds = [];
    this.needsOfActivityService.registeredRoadWorkNeeds = [];

    // Route-Handling only when ActivatedRoute is provided (unit tests might skip it).
    if (!this.activatedRoute) {
      return;
    }

    this.activatedRouteSubscription = this.activatedRoute.params
      .subscribe(params => {
        let idParamString: string = params['id'];

        if (idParamString == "new") {

          // Initialize an empty draft activity with defaults for a new entry.
          this.roadWorkActivityFeature = new RoadWorkActivityFeature();
          this.roadWorkActivityFeature.properties.status = "review";
          this.roadWorkActivityFeature.properties.isPrivate = true;
          this.roadWorkActivityFeature.properties.costsType = "municipal";
          this.roadWorkActivityFeature.properties.isEditingAllowed = true;
          this.roadWorkActivityFeature.properties.created = new Date();
          this.roadWorkActivityFeature.properties.lastModified = new Date();

        } else {

          let constProjId: string = params['id'];

          // Load a single activity by UUID/id from the backend.
          this.roadWorkActivityService.getRoadWorkActivities({ id: constProjId })
            .subscribe({
              next: (roadWorkActivities) => {
                if (roadWorkActivities.length === 1) {
                  // Set the road work activity as active
                  this.setActiveRoadWorkActivity(roadWorkActivities[0])

                  // Update the due date
                  this._updateDueDate();
                  this._updateAllInvolvedUsersFromConsults();

                  // Load needs related to the activity (assigned vs registered).
                  if (this.roadWorkActivityFeature?.properties.roadWorkNeedsUuids.length !== 0) {
                    this.roadWorkNeedService.getRoadWorkNeeds({
                    	roadWorkActivityUuid: this.roadWorkActivityFeature?.properties.uuid
                    }).subscribe({
                        next: (roadWorkNeeds) => {
                          // Set the related road work needs as active
                          this.setActiveRoadworkNeeds(roadWorkNeeds)

                          // Populate helper lists and compute phase due date.
                          this._updateAllInvolvedUsersFromNeeds(roadWorkNeeds);
                          this._updatePrimaryNeed();
                        },
                        error: (error) => {
                        }
                      });
                  }
                }

                // Navigate to specific sub-tab when query param is present.
                this.activatedRoute.queryParams.subscribe(params => {
                  const tabName = params["open_tab"];
                  if (tabName == "bedarfsklaerung1") {
                    this.selectedTabIndex = 3;
                    this.selectedSubTabIndex = 1;
                  } else if (tabName == "bedarfsklaerung2") {
                    this.selectedTabIndex = 3;
                    this.selectedSubTabIndex = 2;
                  } else if (tabName == "stellungnahme") {
                    this.selectedTabIndex = 3;
                    this.selectedSubTabIndex = 3;
                  }
                });

              },
              error: (error) => {
              }
            });

        }

      });

  }
  
  ngAfterViewInit(): void {
    setTimeout(() => {
      try {                        
        window.addEventListener('resize', this.resizeHandler);          
      } catch (error) {
        console.error("Fehler beim Initialisieren des Resize-Listeners", error);        
      }
    });
  }

  setActiveRoadWorkActivity(roadWorkActivity: RoadWorkActivityFeature) {
    // Convert backend geometry to a typed model class for the OL map.
    let rwPoly: RoadworkPolygon = new RoadworkPolygon();
    rwPoly.coordinates = roadWorkActivity.geometry.coordinates;
    roadWorkActivity.geometry = rwPoly;
    this.roadWorkActivityFeature = roadWorkActivity;
    this.repeatSks = false;
    if (roadWorkActivity.properties.isEditingAllowed) this.dateSksPlannedControl.enable({ emitEvent: false });
    this.involvedOrgsNames = [];
    this.primaryNeed = new RoadWorkNeedFeature();

    // Normalize zero-values to undefined for optional numeric inputs.
    let roadWorkActivityFeature: RoadWorkActivityFeature = this.roadWorkActivityFeature as RoadWorkActivityFeature;
    if (roadWorkActivityFeature.properties.costs == 0)
      roadWorkActivityFeature.properties.costs = undefined;
    if (roadWorkActivityFeature.properties.investmentNo == 0)
      roadWorkActivityFeature.properties.investmentNo = undefined;

    // Resolve management area and set its manager on the activity.
    this.managementAreaService.getIntersectingManagementArea(roadWorkActivityFeature.geometry)
      .subscribe({
        next: (managementArea) => {
          if (managementArea) {
            this.managementArea = managementArea;
            if (this.roadWorkActivityFeature)
              this.roadWorkActivityFeature.properties.areaManager = managementArea.manager;
          }
        },
        error: (error) => {
        }
      });

    // Pre-fill project type control for the UI.
    this.projectTypeEnumControl.setValue(roadWorkActivity.properties.projectType);
  }

  setActiveRoadworkNeeds(roadWorkNeeds: RoadWorkNeedFeature[]) {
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

    // Detect needs with documents for display.
    let assignedRoadWorkNeedsWithDocuments: RoadWorkNeedFeature[] = [];
    for (let assignedRoadWorkNeed of assignedRoadWorkNeeds) {
      if ((assignedRoadWorkNeed.properties.documentAtts &&
        assignedRoadWorkNeed.properties.documentAtts.length != 0)
        || assignedRoadWorkNeed.properties.url
      ) {
        assignedRoadWorkNeedsWithDocuments.push(assignedRoadWorkNeed);
      }
    }
    this.needsOfActivityService.assignedRoadWorkNeedsWithDocuments = assignedRoadWorkNeedsWithDocuments;
  }

  /** Publish wrapper: toggles privacy to public and saves/creates accordingly. */
  publish() {
    if (this.roadWorkActivityFeature) {
      if (this.roadWorkActivityFeature.properties.uuid)
        this.update(true);
      else
        this.add(true);
    }
  }

  /** Save wrapper: validates key fields, then updates or creates. */
  async save() {
    if (!this.activityProperties?.validateProjectKind()) {
      this.snckBar.open("Bitte wählen Sie eine Projekt-Art aus.", "", {
        duration: 4000
      });
      return;
    }

    if (this.roadWorkActivityFeature) {
      if (this.roadWorkActivityFeature.properties.uuid)
      {
        let delay = 0;

        // Save existing activity
        this.update();

        try {
          await this.activityJournal?.save();
        } catch (error: any) {
          // Show message delayed to avoid eating the previous snckBar
          delay += 4000;
          setTimeout(() => {
            this.snckBar.open("Fehler beim Speichern des Journals", "", { duration: 4000 });
          }, delay);
        }
        
        try {
          await this.activityProperties?.save();
        } catch (error: any) {
          // Show message delayed to avoid eating the previous snckBar
          delay += 4000;
          setTimeout(() => {
            this.snckBar.open("Fehler beim Speichern der Projekt/Phasenverantwortung", "", { duration: 4000 });
          }, delay);
        }
      }
      else
      {
        // Add new activity
        this.add();
      }
    }
  }

  /**
   * Create new activity on the server.
   * - When `publish` is true, flips `isPrivate` to false before sending.
   * - Restores `isPrivate` if backend responds with an error.
   */
  add(publish: boolean = false) {
    if (this.roadWorkActivityFeature) {
      if (publish) this.roadWorkActivityFeature.properties.isPrivate = false;
      this.roadWorkActivityService.addRoadworkActivity(this.roadWorkActivityFeature)
        .subscribe({
          next: (roadWorkActivityFeature) => {
            if (this.roadWorkActivityFeature) {
              ErrorMessageEvaluation._evaluateErrorMessage(roadWorkActivityFeature);
              if (roadWorkActivityFeature.errorMessage.trim().length !== 0) {
                if (publish) this.roadWorkActivityFeature.properties.isPrivate = true;
                this.snckBar.open(roadWorkActivityFeature.errorMessage, "", {
                  duration: 4000
                });
              } else {
                let successMassage: string = "Bauvorhaben wurde erfolgreich erstellt";
                if (publish) successMassage += " und publiziert";
                this.snckBar.open(successMassage, "", {
                  duration: 4000,
                });
                this.router.navigate(["/activities/" + roadWorkActivityFeature.properties.uuid]);
              }
            }
          },
          error: (error) => {
            this.snckBar.open("Unbekannter Fehler beim Senden des Bauvorhabens", "", {
              duration: 4000,
            });
            if (this.roadWorkActivityFeature && publish)
              this.roadWorkActivityFeature.properties.isPrivate = true;
          }
        });
    }
  }

  /**
   * Update existing activity on the server.
   * - Supports optional `publish` and/or immediate status change (`newStatus`).
   * - Restores previous flags on failure; updates child views on success.
   */
  update(publish: boolean = false, newStatus: string = "") {
    if (this.roadWorkActivityFeature && this.roadWorkActivityFeature.properties.uuid) {
      if (this.repeatSks && !this.roadWorkActivityFeature.properties.repeatSksDate) {
        this.snckBar.open('Bitte wählen Sie den neuen SKS-Termin.', '', { duration: 4000 });
        return;
      }
      if (publish) this.roadWorkActivityFeature.properties.isPrivate = false;
      let oldStatus = this.roadWorkActivityFeature.properties.status;
      if (newStatus) this.roadWorkActivityFeature.properties.status = newStatus;
      this.managementAreaService.getIntersectingManagementArea(this.roadWorkActivityFeature.geometry)
        .subscribe({
          next: (managementArea) => {
            if (managementArea) {
              this.roadWorkActivityService.updateRoadWorkActivity(this.roadWorkActivityFeature)
                .subscribe({
                  next: (roadWorkActivityFeature) => {
                    if (this.roadWorkActivityFeature) {
                      ErrorMessageEvaluation._evaluateErrorMessage(roadWorkActivityFeature);
                      if (roadWorkActivityFeature.errorMessage.trim().length !== 0) {
                        if (publish) this.roadWorkActivityFeature.properties.isPrivate = true;
                        if (newStatus) this.roadWorkActivityFeature.properties.status = oldStatus;
                        this.snckBar.open(roadWorkActivityFeature.errorMessage, "", {
                          duration: 4000
                        });
                      } else {
                        // Normalize zero as undefined to keep inputs empty where appropriate.
                        if (roadWorkActivityFeature.properties.costs == 0)
                          roadWorkActivityFeature.properties.costs = undefined;
                        if (roadWorkActivityFeature.properties.investmentNo == 0)
                          roadWorkActivityFeature.properties.investmentNo = undefined;
                        this.roadWorkActivityFeature = roadWorkActivityFeature;
                        this.repeatSks = false;
                        if (roadWorkActivityFeature.properties.isEditingAllowed) this.dateSksPlannedControl.enable({ emitEvent: false });
                        this.managementArea = managementArea;

                        // Inform the OL-layer styling if activity is finished.
                        if (roadWorkActivityFeature.properties.status == "coordinated" &&
                          (roadWorkActivityFeature.properties.dateSksReal || roadWorkActivityFeature.properties.sksHistory?.length)) {
                          this.editActivityMap.setRoadworkActivityFinished();
                        }

                        // Refresh dependent UI parts.
                        this._updateDueDate();
                        this.reportingItemsInconsult1.ngOnInit();
                        this.reportingItemsInconsult2.ngOnInit();
                        this.reportingItemsReporting.ngOnInit();

                        let successMassage: string = "Bauvorhaben wurde erfolgreich gespeichert";
                        if (publish) successMassage += " und publiziert";
                        // Inform the user without blocking edits to imported activities without needs.
                        const hasNoAssignedNeeds = !roadWorkActivityFeature.properties.isPrivate
                          && this.needsOfActivityService.assignedRoadWorkNeeds.length === 0;
                        if (hasNoAssignedNeeds) {
                          successMassage += ". Hinweis: Diesem Bauvorhaben ist kein Bedarf zugewiesen.";
                        }
                        this.snckBar.open(successMassage, "", {
                          duration: hasNoAssignedNeeds ? 6500 : 4000,
                        });
                      }
                    }
                  },
                  error: (error) => {
                    if (this.roadWorkActivityFeature) {
                      if (publish) this.roadWorkActivityFeature.properties.isPrivate = true;
                      if (newStatus) this.roadWorkActivityFeature.properties.status = oldStatus;
                    }
                    this.snckBar.open("Unbekannter Fehler beim Senden des Bauvorhabens", "", {
                      duration: 4000
                    });
                  }
                });
            }
          },
          error: (error) => {
          }
        });
    }
  }

  /** Sync enum value into the model when the UI control changes. */
  onRoadWorkActivityEnumChange() {
    if (this.roadWorkActivityFeature && this.roadWorkActivityFeature.properties.uuid) {

      if (this.projectTypeEnumControl.value === "type_k") {
        this.roadWorkActivityFeature.properties.isMinorWork = true;
      }
      else {
        this.roadWorkActivityFeature.properties.isMinorWork = false;
      }

      this.roadWorkActivityFeature.properties.projectType = this.projectTypeEnumControl.value;
    }
  }

  /** Registers the traffic manager for the activity via backend call. */
  registerTrafficManager() {
    if (this.roadWorkActivityFeature && this.roadWorkActivityFeature.properties.uuid) {
      this.roadWorkActivityService.registerTrafficManager(this.roadWorkActivityFeature)
        .subscribe({
          next: (roadWorkActivityFeature) => {
            if (roadWorkActivityFeature) {
              ErrorMessageEvaluation._evaluateErrorMessage(roadWorkActivityFeature);
              if (roadWorkActivityFeature.errorMessage.trim().length !== 0) {
                this.snckBar.open(roadWorkActivityFeature.errorMessage, "", {
                  duration: 4000
                });
              } else {
                this.roadWorkActivityFeature = roadWorkActivityFeature;
                this.snckBar.open("Bauvorhaben wurde gespeichert", "", {
                  duration: 4000,
                });
              }
            }
          },
          error: (error) => {
          }
        });
    }
  }

  /**
   * UI helper: determines whether a status option should be disabled given the current status.
   * The matrix encodes the allowed forward-only transitions per process phase.
   */
  checkStatusDisabled(currValue: string, valueToCheck: string): boolean {
    if (currValue === 'review') {
      if (valueToCheck === 'review')
        return true;
      else
        return false;
    } else if (currValue === 'inconsult1') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult1')
        return true;
      else
        return false;
    } else if (currValue === 'verified1') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult1')
        return true;
      else if (valueToCheck === 'verified1')
        return true;
      else
        return false;
    } else if (currValue === 'inconsult2') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult2')
        return true;
      else
        return false;
    } else if (currValue === 'verified2') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult2')
        return true;
      else if (valueToCheck === 'verified2')
        return true;
      else
        return false;
    } else if (currValue === 'reporting') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult1')
        return true;
      else if (valueToCheck === 'verified1')
        return true;
      else if (valueToCheck === 'reporting')
        return true;
      else
        return false;
    } else if (currValue === 'coordinated' ||
      currValue === 'suspended') {
      if (valueToCheck === 'review')
        return true;
      else if (valueToCheck === 'inconsult1')
        return true;
      else if (valueToCheck === 'verified1')
        return true;
      else if (valueToCheck === 'inconsult2')
        return true;
      else if (valueToCheck === 'verified2')
        return true;
      else if (valueToCheck === 'reporting')
        return true;
      else if (valueToCheck === 'coordinated')
        return true;
      else
        return false;
    }
    return true;
  }

  /** Returns a background-color style string for the due-date chip (red/orange/green). */
  getColorDueDate(): string {
    if (this.dueDate) {
      const today: Date = new Date();
      const dueDate: Date = new Date(this.dueDate);
      let threeDaysBeforeDue: Date = new Date(dueDate);
      threeDaysBeforeDue.setDate(dueDate.getDate() - 3);
      let oneDayAfterDue = new Date(dueDate);
      oneDayAfterDue.setDate(dueDate.getDate() + 1);
      if (today >= oneDayAfterDue)
        return "background-color: rgb(255, 109, 109);";
      else if (today >= threeDaysBeforeDue)
        return "background-color: rgb(255, 194, 109);";
    }
    return "background-color: rgb(109, 255, 121);";
  }

  /**
   * Toggle a user in/out of the involved users list (immutable update for change detection).
   */
  // TODO: Unused, finalize and use or remove? (14.07.2026)
  changeInvolvedUsers(user: User) {
    if (this.roadWorkActivityFeature) {
      let involvedUsersCopy = [...this.roadWorkActivityFeature.properties.involvedUsers];

      const index = involvedUsersCopy.findIndex((involvedUser) => involvedUser.uuid === user.uuid);

      if (index === -1) {
        // Not involved yet, add
        involvedUsersCopy.push(user);
      } else {
        // Already involved, remove
        involvedUsersCopy.splice(index, 1);
      }

      this.roadWorkActivityFeature.properties.involvedUsers = involvedUsersCopy;
    }
  }

  /** Returns true if the given user is currently an involved user for this activity. */
  // TODO: Unused, finalize and use or remove? (14.07.2026)
  isInvolvedUser(user: User): boolean {
    return this.roadWorkActivityFeature ? this.roadWorkActivityFeature.properties.involvedUsers.some(
      (involvedUser) => involvedUser.uuid === user.uuid
    )
      : false;
  }

  /** Convenience variant used by template bindings (by UUID). */
  // TODO: Unused, finalize and use or remove? (14.07.2026)
  isInvolvedUserSelected(userUuid: string): boolean {
    if (this.roadWorkActivityFeature) {
      for (let involvedUser of this.roadWorkActivityFeature.properties.involvedUsers) {
        if (involvedUser.uuid == userUuid)
          return true;
      }
    }
    return false;
  }

  /** Show/hide inline help text for project type selection. */
  switchProjectTypeInfo() {
    this.showProjectTypeInfo = !this.showProjectTypeInfo;
  }

  /**
   * Upload a PDF to the activity:
   * - Wraps file in FormData and sends via DocumentService.
   * - On success, pushes the returned document attachment into the activity.
   */
  uploadPdf(event: any) {
    if (this.roadWorkActivityFeature && event && event.target &&
      event.target.files && event.target.files.length > 0) {
      let file: File = event.target.files[0]
      let formData: FormData = new FormData();
      formData.append("pdfFile", file, file.name);
      this.documentService.uploadDocument(this.roadWorkActivityFeature.properties.uuid, formData, "roadworkactivity").subscribe({
        next: (documentAtts) => {
          ErrorMessageEvaluation._evaluateErrorMessage(documentAtts);
          if (documentAtts !== null && documentAtts.errorMessage !== null &&
            documentAtts.errorMessage.trim().length !== 0) {
            this.snckBar.open(documentAtts.errorMessage, "", {
              duration: 4000
            });
          } else {
            this.roadWorkActivityFeature!.properties.documentAtts!.push(documentAtts);
            this.snckBar.open("PDF-Dokument wurde erfolgreich hochgeladen", "", {
              duration: 4000,
            });
          }
        },
        error: (error) => {
          this.snckBar.open("Fehler beim Upload des PDF-Dokuments.", "", {
            duration: 4000
          });
        }
      });
    }
  }

  /**
   * Download an attached PDF in a new browser tab using a blob URL.
   * Shows a snackbar if no document is available.
   */
  downloadPdf(documentUuid: string) {
    if (this.roadWorkActivityFeature) {
      this.documentService.getDocument(this.roadWorkActivityFeature.properties.uuid, documentUuid, "roadworkactivity")
        .subscribe({
          next: (documentData) => {
            if (documentData === null || documentData.size === 0) {
              this.snckBar.open("Dieses Bauvorhaben hat kein angehängtes PDF-Dokument.", "", {
                duration: 4000
              });
            } else {
              let objUrl = window.URL.createObjectURL(documentData);
              let newBrowserTab = window.open();
              if (newBrowserTab)
                newBrowserTab.location.href = objUrl;
            }
          },
          error: (error) => {
            this.snckBar.open("Fehler beim Download des PDF-Dokuments.", "", {
              duration: 4000
            });
          }
        });
    }
  }

  /**
   * Delete an attached PDF and remove it from the activity's attachments list.
   */
  deletePdf(documentUuid: string) {
    if (this.roadWorkActivityFeature) {
      this.documentService.deleteDocument(this.roadWorkActivityFeature.properties.uuid, documentUuid, "roadworkactivity")
        .subscribe({
          next: (documentData) => {
            this.roadWorkActivityFeature!.properties.documentAtts =
              this.roadWorkActivityFeature!.properties.documentAtts?.
                filter((docAttr) => docAttr.uuid !== documentUuid);
            this.snckBar.open("Angehängtes PDF-Dokument wurde gelöscht", "", {
              duration: 4000
            });
          },
          error: (error) => {
            this.snckBar.open("Fehler beim Löschen des PDF-Dokuments.", "", {
              duration: 4000
            });
          }
        });
    }
  }

  /**
   * Remove activity:
   * - If the activity is private, delete directly.
   * - Otherwise, open a confirmation dialog; the dialog handles deletion flow.
   */
  removeRoadworkActivity() {
    if (this.roadWorkActivityFeature) {
      if (this.roadWorkActivityFeature.properties.isPrivate) {
        this._deleteRoadworkActivity(this.roadWorkActivityFeature.properties.uuid);
      } else {
        this.dialog.open(DeleteActivityDialogComponent,
          { data: { roadWorkActivityUuid: this.roadWorkActivityFeature?.properties.uuid } }
        );
      }
    }
  }

  /** Returns true if firstDate strictly precedes secondDate (both defined). */
  isFirstDateBefore(firstDate?: Date, secondDate?: Date): boolean {
    if (firstDate && secondDate) {
      let firstDateObj = new Date(firstDate);
      let secondDateObj = new Date(secondDate);
      return firstDateObj.getTime() < secondDateObj.getTime();
    }
    return false;
  }

  /** Compute temporal factor for a need relative to the activity's primary need. */
  calcTimeFactor(compareNeed: RoadWorkNeedFeature): number {
    return TimeFactorHelper.calcTimeFactor(compareNeed, this.primaryNeed);
  }

  /**
   * Returns whether a given date lies within the planned construction date range.
   * - Inclusive range; safeguards against timezone effects.
   */
  isDateWithinConstruction(dateToCheck?: Date): boolean {
    const p = this.roadWorkActivityFeature?.properties;
    const start = p?.startOfConstruction;
    const end = p?.endOfConstruction;
    if (!dateToCheck || !start || !end) return false; // ohne Zeitraum NICHT grün

    const s = new Date(start);
    const e = new Date(end);
    const d = new Date(dateToCheck);

    // robust against time zone shifts:
    s.setHours(0, 0, 0, 0);
    e.setHours(23, 59, 59, 999);
    d.setHours(12, 0, 0, 0);

    return d >= s && d <= e;
  }

  /** Whether the activity has both start and end construction dates. */
  hasConstructionRange(): boolean {
    const p = this.roadWorkActivityFeature?.properties;
    return !!(p?.startOfConstruction && p?.endOfConstruction);
  }

  /** Finds the "primary" assigned need if present; otherwise returns a new (empty) need. */
  _updatePrimaryNeed() {
    if (this.needsOfActivityService.assignedRoadWorkNeeds.length > 0) {
      for (let roadWorkNeed of this.needsOfActivityService.assignedRoadWorkNeeds) {
        if (roadWorkNeed.properties.isPrimary) {
          this.primaryNeed = roadWorkNeed;
          return;
        }
      }
    }
    this.primaryNeed = new RoadWorkNeedFeature();
  }

  /** Reset study dates when "isStudy" is toggled off. */
  onChangeIsStudy() {
    if (this.roadWorkActivityFeature) {
      if (!this.roadWorkActivityFeature.properties.isStudy) {
        this.roadWorkActivityFeature.properties.dateStudyStart = undefined;
        this.roadWorkActivityFeature.properties.dateStudyEnd = undefined;
      }
    }
  }

  /** Clean up route subscription if it was created. */
  ngOnDestroy() {
    // unsubscribing only if a subscription exists
    if (this.activatedRouteSubscription) {
      this.activatedRouteSubscription.unsubscribe();
    }

    window.removeEventListener('resize', this.resizeHandler);
    if (this.chartInstance) {
      this.chartInstance.dispose();
      this.chartInstance = undefined;
    }
  }

  /** Internal deletion helper that handles result snackbars and redirect. */
  private _deleteRoadworkActivity(roadWorkActivityUuid: string) {
    this.roadWorkActivityService.deleteRoadWorkActivity(roadWorkActivityUuid).subscribe({
      next: (errorMessage) => {
        if (errorMessage != null && errorMessage.errorMessage != null &&
          errorMessage.errorMessage.trim().length !== 0) {
          ErrorMessageEvaluation._evaluateErrorMessage(errorMessage);
          this.snckBar.open(errorMessage.errorMessage, "", {
            duration: 4000
          });
        } else {
          this.router.navigate(["/activities/"]);
          this.snckBar.open("Bauvorhaben wurde gelöscht", "", {
            duration: 4000,
          });
        }
      },
      error: (error) => {
      }
    });
  }

  /**
   * Build the union of involved users from all needs linked to the activity.
   * Shows a warning if needs could not be loaded.
   */
  private _updateAllInvolvedUsersFromNeeds(roadWorkNeeds: RoadWorkNeedFeature[]) {
    // Clear involved users
    this.involvedUsersFromNeeds = [];

    for (let roadWorkNeed of roadWorkNeeds) {
      this.involvedUsersFromNeeds.push(roadWorkNeed.properties.orderer);
    }

    // add organisational units from involved need users
    for (const involvedUser of this.involvedUsersFromNeeds ?? []) {
      const abbr = involvedUser?.organisationalUnit?.abbreviation;
      if (abbr && !this.involvedOrgsNames.includes(abbr)) this.involvedOrgsNames.push(abbr);
    }
    this.involvedOrgsNames.sort();
  }

    /**
   * Build the union of involved users from all consults linked to the activity.
   * Shows a warning if consults could not be loaded.
   */
  private _updateAllInvolvedUsersFromConsults() {
    if (this.roadWorkActivityFeature?.properties.roadWorkNeedsUuids?.length) {
      // Load all inputs for the activity and keep only those for the active phase.
      this.consultationService.getConsultationInputs(this.roadWorkActivityFeature.properties.uuid)
        .subscribe({
          next: (consultationInputs) => {
            // Clear involved users
            this.involvedUsersFromConsults = [];

            if (consultationInputs) {
              if (consultationInputs.length > 0 && consultationInputs[0]) {
                ErrorMessageEvaluation._evaluateErrorMessage(consultationInputs[0]);
                if (consultationInputs[0].errorMessage.trim().length !== 0) {
                  this.snckBar.open(consultationInputs[0].errorMessage, "", {
                    duration: 4000
                  });
                } else {
                  for (let consultationInput of consultationInputs) {
                    if (consultationInput.ordererFeedback /* Rückmeldung erhalten */
                      && consultationInput.ordererFeedback != 'no_requirement_anymore' /* Bedarf vorhanden/Bedarf weiterhin vorhanden */
                      && consultationInput.feedbackPhase.startsWith("inconsult") /* Exclude Stellungsnahme */){
                      this.involvedUsersFromConsults.push(consultationInput.inputBy)
                    }
                  }

                  // add organisational units from consult users
                  for (const involvedUser of this.involvedUsersFromConsults ?? []) {
                    const abbr = involvedUser?.organisationalUnit?.abbreviation;
                    if (abbr && !this.involvedOrgsNames.includes(abbr)) this.involvedOrgsNames.push(abbr);
                  }
                  this.involvedOrgsNames.sort();
                }
              }
            }
          },
          error: (error) => {
            this.snckBar.open("Organisationen konnten nicht geladen werden", "", {
              duration: 4000,
            });
          }
        });
    }
  }

  /**
   * Compute and store the due date for the current phase:
   * - For consultation phases: uses dateConsultEnd1/2.
   * - For reporting: uses dateReportEnd.
   * - For coordinated: uses dateInfoEnd.
   * - Otherwise: defaults to 7 days from today (informational).
   */
  public _updateDueDate() {
    if (this.roadWorkActivityFeature) {
      if (this.roadWorkActivityFeature.properties.status == "inconsult1" ||
        this.roadWorkActivityFeature.properties.status == "verified1" ||
        this.roadWorkActivityFeature.properties.status == "inconsult2" ||
        this.roadWorkActivityFeature.properties.status == "verified2") {
        if (this.roadWorkActivityFeature.properties.dateConsultEnd1)
          this.dueDate = new Date(this.roadWorkActivityFeature.properties.dateConsultEnd1);
        else if (this.roadWorkActivityFeature.properties.dateConsultEnd2)
          this.dueDate = new Date(this.roadWorkActivityFeature.properties.dateConsultEnd2);
      } else if (this.roadWorkActivityFeature.properties.status == "reporting") {
        if (this.roadWorkActivityFeature.properties.dateReportEnd)
          this.dueDate = this.roadWorkActivityFeature.properties.dateReportEnd;
      } else if (this.roadWorkActivityFeature.properties.status == "coordinated") {
        /*if (this.roadWorkActivityFeature.properties.dateInfoEnd)
          this.dueDate = this.roadWorkActivityFeature.properties.dateInfoEnd;*/ // dateInfoEnd removed in #650
      } else {
        this.dueDate = new Date();
        this.dueDate.setDate(this.dueDate.getDate() + 7);
      }
    }
  }

  /**
   * Temporary method (quick fix) to get the consult users for the notification email in 'Vernehmlassung' -> 'Übersicht'.
   * The 'Übersicht' tab (the one with the email) seems to be the only part of 'Vernehmlassung' not refactored yet.
   * Better move 'Vernehmlassung' -> 'Übersicht' to a separete component as well.
   */
  private async getConsultationUserEmails(feedbackPhase: string): Promise<string[]> {
    if (!this.roadWorkActivityFeature) {
      return [];
    }
    
    // load all inputs for the activity
    const allConsultationInputs = await firstValueFrom(
      this.consultationService.getConsultationInputs(this.roadWorkActivityFeature.properties.uuid)
    )
    
    // exclude the consultations from other phases and get the user email from the consultations.
    let consultationUserEmails = []
    for (let consultationInput of allConsultationInputs) {
      if (consultationInput.feedbackPhase === feedbackPhase) {
        if (consultationInput.inputBy?.mailAddress) {
          consultationUserEmails.push(consultationInput.inputBy.mailAddress);
        }
      }
    }

    // remove dublicates
    consultationUserEmails = [...new Set(consultationUserEmails)]

    return consultationUserEmails;
  }

  /**
   * Compose and open a "mailto:" link to invite/notify involved users depending on the new status.
   * - Adds the logged-in user as CC.
   * - Includes deep links to open the appropriate tab in the UI.
   * - Inserts phase-specific wording and deadlines if available.
   */
  public async openMail(newStatus: string): Promise<void> {
    if (!this.roadWorkActivityFeature ||
      (newStatus !== 'inconsult1' && newStatus !== 'inconsult2' && newStatus !== 'reporting')) {
      return;
    }

    const activity = this.roadWorkActivityFeature;
    const props = activity.properties;

    if (activity.geometry && !props.areaManager) {
      await this.getAreaManager(activity.geometry);
    }

    let consultationEmails: string[];
    try {
      consultationEmails = await this.getConsultationUserEmails(newStatus);
    } catch (error) {
      console.error('Error loading consultation recipients:', error);
      this.snckBar.open('E-Mail-Empfänger konnten nicht geladen werden.', '', { duration: 4000 });
      return;
    }

    const recipients = [...new Set(consultationEmails.map(email => email.trim()).filter(Boolean))];
    const recipientKeys = new Set(recipients.map(email => email.toLowerCase()));
    const loggedInUser = this.userService.getLocalUser();
    const areaManager = props.areaManager;
    const ccEmails = [...new Set(
      [loggedInUser?.mailAddress, areaManager?.mailAddress]
        .filter((email): email is string => !!email)
        .map(email => email.trim())
        .filter(Boolean)
    )].filter(email => !recipientKeys.has(email.toLowerCase()));

    const phase = newStatus === 'inconsult1'
      ? 'Bedarfsklärung - 1.Iteration'
      : newStatus === 'inconsult2'
        ? 'Bedarfsklärung - 2.Iteration'
        : 'Stellungnahme';

    const subject = `Die ${phase} zum Bauvorhaben '${props.name}' beginnt. Deine Meinung ist gefragt.`;
    const tabName = newStatus === 'inconsult1'
      ? 'bedarfsklaerung1'
      : newStatus === 'inconsult2'
        ? 'bedarfsklaerung2'
        : 'stellungnahme';

    const activityUrl = `${environment.fullAppPath}activities/${props.uuid}`;
    const deepLink = `${activityUrl}?open_tab=${tabName}`;
    const paragraphs: string[] = [
      'Liebe Kolleginnen und Kollegen',
      newStatus === 'reporting'
        ? 'Das nachfolgende Bauvorhaben ist aktuell in der Vernehmlassung (elektronische Zirkulation).'
        : 'Der untenstehende Bedarf wurde bei uns eingegeben und ist aktuell in der Vernehmlassung (elektronische Zirkulation).',
      deepLink,
      activityUrl,
      `Bezeichnung: ${props.name}`
    ];

    if (newStatus === 'inconsult1' || newStatus === 'inconsult2') {
      paragraphs.push(
        'Bitte beurteile, ob in deinem Bereich Bedarf zum Mitbauen besteht oder nicht. Mit Klick auf obigen Link gelangst du zum Bauvorhaben.',
        'Sollte Bedarf vorhanden sein, so bitten wir dich, den Button «Bedarf erfassen» zu benutzen (Hinweis: Perimeter und Zeitbedarf sind als Vorschlag bereits hinterlegt und können individuell angepasst werden – du findest den Button bei der Vernehmlassung ganz unten). Du hilfst uns durch Erfassen eines neuen Bedarfs, dein Anliegen besser zu verstehen. Sollte kein Interesse bestehen, dann wähle bitte «Kein Bedarf».'
      );
    } else {
      paragraphs.push('Mit Klick auf obigen Link kannst du das Bauvorhaben beurteilen und bei Bedarf eine Rückmeldung geben.');
    }

    const dueDate = newStatus === 'inconsult1'
      ? props.dateConsultEnd1
      : newStatus === 'inconsult2'
        ? props.dateConsultEnd2
        : props.dateReportEnd;
    if (dueDate) {
      const dueDateText = new Date(dueDate).toLocaleDateString('de-CH');
      paragraphs.push(newStatus === 'reporting'
        ? `Die Stellungnahme läuft bis zum ${dueDateText}`
        : `Die Bedarfsklärung läuft bis zum ${dueDateText}`);
    }

    if (newStatus === 'reporting') {
      paragraphs.push('Mit «Senden» übermittelst du uns deine Rückmeldung.');
    }

    const amName = areaManager
      ? `${areaManager.firstName ?? ''} ${areaManager.lastName ?? ''}`.trim() || 'Gebietsmanagement'
      : 'Gebietsmanagement';
    paragraphs.push('Vielen Dank für deine Teilnahme.', 'Freundliche Grüsse.', amName);

    // Encode each mailto query parameter exactly once, including nested URLs.
    const body = paragraphs.join('\r\n\r\n');
    const mailto = `mailto:${recipients.join(',')}` +
      '?' + [
        ...(ccEmails.length ? [`cc=${encodeURIComponent(ccEmails.join(','))}`] : []),
        `subject=${encodeURIComponent(subject)}`,
        `body=${encodeURIComponent(body)}`
      ].join('&');

    window.open(mailto, '_blank', 'noreferrer');
  }

  /**
   * Ensures that the activity has a resolved area manager:
   * - Queries backend for intersecting management area and copies its manager.
   */
  async getAreaManager(geometry: any): Promise<void> {
    try {
      const result = await firstValueFrom(
        this.managementAreaService.getIntersectingManagementArea(geometry)
      );

      const areaManager = result?.manager;

      if (this.roadWorkActivityFeature && areaManager) {
        this.roadWorkActivityFeature.properties.areaManager = areaManager;
      }
    } catch (error) {
      console.error('Error getting area manager:', error);
    }
  }

  /**
   * Persist inline comments/notes on a specific related need.
   * Shows translated backend errors via snackbar if present.
   */
  updateComment(roadWorkNeed: RoadWorkNeedFeature) {
    this.roadWorkNeedService.updateRoadWorkNeed(roadWorkNeed)
      .subscribe({
        next: (roadWorkNeed) => {
          if (roadWorkNeed) {
            ErrorMessageEvaluation._evaluateErrorMessage(roadWorkNeed);
            if (roadWorkNeed.errorMessage.trim().length !== 0) {
              this.snckBar.open(roadWorkNeed.errorMessage, "", {
                duration: 4000
              });
            } else {
              this.snckBar.open("Bemerkung gespeichert", "", {
                duration: 4000
              });
            }
          }
        },
        error: (error) => {
          this.snckBar.open("Unbekannter Fehler beim Speichern der Bemerkung", "", {
            duration: 4000
          });
        }
      });

  }

  /**
   * Full UI refresh convenience:
   * - Re-runs init of child reporting components and this component.
   * - Refreshes helper lists, due date, and asks the map component to repaint.
   */
  refresh() {
    this.reportingItemsInconsult1?.ngOnInit();
    this.reportingItemsInconsult2?.ngOnInit();
    this.reportingItemsReporting?.ngOnInit();
    this.ngOnInit();
    this.editActivityMap?.refresh();
    this.activityJournal?.refresh();
    this.activityProperties?.refresh();
    //this.editActivityMap?.updateRoadworkActivityFeature(this.roadWorkActivityFeature); // missing, todo: cleanup
  }

  getSksNo(selectedDate: Date): number {
    const index = this.configurationData.plannedDatesSks?.findIndex(
      d => new Date(d).getTime() === new Date(selectedDate).getTime()
    ) ?? 0;

    if (index >= 0) {
      return this.configurationData.sksNos[index];
    }

    return -1;
  }

  getKmsNo(selectedDate: Date): number {
    const index = this.configurationData.plannedDatesKms?.findIndex(
      d => new Date(d).getTime() === new Date(selectedDate).getTime()
    ) ?? 0;

    if (index >= 0) {
      return this.configurationData.kmsNos[index];
    }

    return -1;
  }

  repeatSks = false;

  get canRepeatSks(): boolean {
    const p = this.roadWorkActivityFeature?.properties;
    return !!(p?.uuid && p.isEditingAllowed && !p.isMinorWork && p.roadWorkActivityNo?.trim() &&
      ((p.sksNo && p.sksNo > 0 && (p.dateSksReal || p.dateSksPlanned)) || p.sksHistory?.length));
  }

  // Keep the full SKS dropdown visible and disable dates that cannot be used for repetition.
  isEligibleRepeatSksDate(selectedDate: Date): boolean {
    const p = this.roadWorkActivityFeature?.properties;
    if (!p || !selectedDate) return false;
    const previousDates = [p.dateSksReal, p.dateSksPlanned, ...(p.sksHistory || []).map(entry => entry.date)];
    const previous = Math.max(0, ...previousDates.filter(d => !!d).map(d => new Date(d!).getTime()));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const selected = new Date(selectedDate).getTime();
    return !isNaN(selected) && selected > previous && selected >= today.getTime()
      && this.getSksNo(selectedDate) > 0;
  }

  get repeatSksDates(): Date[] {
    return (this.configurationData.plannedDatesSks || []).filter(d => this.isEligibleRepeatSksDate(d));
  }

  toggleRepeatSks(checked: boolean): void {
    this.repeatSks = checked && this.canRepeatSks;
    if (this.roadWorkActivityFeature) this.roadWorkActivityFeature.properties.repeatSksDate = null;
    if (this.repeatSks) this.dateSksPlannedControl.disable({ emitEvent: false });
    else if (this.roadWorkActivityFeature?.properties.isEditingAllowed) this.dateSksPlannedControl.enable({ emitEvent: false });
  }

  // Match date-only values regardless of whether the API returned a string or a Date object.
  compareSksPlannedDates = (left: Date | string | null, right: Date | string | null): boolean => {
    if (left == null || right == null) return left == null && right == null;
    const normalize = (date: Date | string): string => {
      if (typeof date === 'string') return date.substring(0, 10);
      return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    };
    return normalize(left) === normalize(right);
  };

  hasHistoricSksPlannedDate(): boolean {
    const activity = this.roadWorkActivityFeature?.properties;
    if (!activity?.dateSksPlanned || !activity?.sksNo) return false;
    return !(this.configurationData?.plannedDatesSks || []).some(date =>
      this.compareSksPlannedDates(activity.dateSksPlanned ?? null, date));
  }

  onSksPlannedChanged(selectedDate: Date) {
    if (this.roadWorkActivityFeature?.properties) {
      if (this.roadWorkActivityFeature.properties.isMinorWork === true) {
        this.roadWorkActivityFeature.properties.sksNo = this.getKmsNo(selectedDate);
      } else {
        this.roadWorkActivityFeature.properties.sksNo = this.getSksNo(selectedDate);
      }
    }
  }

  normalizeDate(event: MatDatepickerInputEvent<Date>): void {
    return DateHelper.normalizeDate(event);
  }
  
  private resizeHandler = () => {
    this.chartInstance?.resize();
  };  

  private renderConstructionBar = (params: any, api: any) => {
    const categoryIndex = api.value(0);
    const start = api.coord([api.value(1), categoryIndex]);
    const end = api.coord([api.value(2), categoryIndex]);

    const height = 14;

    return {
      type: 'rect',
      shape: {
        x: start[0],
        y: start[1] - height / 2,
        width: end[0] - start[0],
        height
      },
      style: {
        fill: '#005CA9'
      }
    };
  };

  private toDate(value: any): Date | undefined {
    if (!value) {
      return undefined;
    }

    const date = value instanceof Date ? value : new Date(value);

    if (date.getFullYear() <= 1 || isNaN(date.getTime())) {
      return undefined;
    }

    return date;
  }

  private formatChartDate(value?: Date): string {
    if (!value) {
      return '-';
    }

    return value.toLocaleDateString('de-CH');
  }  

  toggleTimelineChart(): void {

    this.showTimelineChart = !this.showTimelineChart;

    if (this.showTimelineChart) {

      setTimeout(() => {
        this.initChart();
      });
    }
  }

  getTimelineChartImage(): string | null {
    return this.chartInstance?.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: '#fff'
    }) ?? null;
  }

  initChart(): void {
    if (!this.timelineChartRef?.nativeElement) {
      return;
    }

    if (this.chartInstance) {
      this.chartInstance.dispose();
    }

    const chartData = this.buildTimelineChartData();

    this.chartInstance = echarts.init(this.timelineChartRef.nativeElement);

    this.chartInstance.setOption({
      title: {
        text: 'Terminansicht Bedarfe',
        left: 10,
        top: 5,
        textStyle: {
          fontSize: 14,
          fontWeight: 'normal'
        }
      },

      legend: {
        top: 30,
        data: [
          'Voraussichtliche Bauzeit',
          'Frühester Baubeginn',
          'Wunsch Baubeginn',
          'Späteste Inbetriebnahme'
        ]
      },

      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const d = params.data?.raw;

          if (!d) {
            return '';
          }

          return `
            <b>${d.label}${d.isPrimary ? ' / Auslösend' : ''}</b><br/>
            Frühester Baubeginn: ${this.formatChartDate(d.early)}<br/>
            Wunsch Baubeginn: ${this.formatChartDate(d.wish)}<br/>
            Späteste Inbetriebnahme: ${this.formatChartDate(d.late)}<br/>
            Dauer der Bautätigkeit: ${d.constructionDurationDays ?? '-'} Tage<br/>
            Spätest möglicher Baubeginn: ${this.formatChartDate(d.constructionStart)}
          `;
        }
      },

      grid: {
        left: 120,
        right: 40,
        top: 90,
        bottom: 55
      },

      xAxis: [
        {
          // dolna linia: tylko Q1, Q2, Q3, Q4
          type: 'time',
          min: chartData.minDate,
          max: chartData.maxDate,

          splitNumber: chartData.quarterCount,

          minInterval: 1000 * 60 * 60 * 24 * 80,
          maxInterval: 1000 * 60 * 60 * 24 * 95,

          axisLabel: {
            hideOverlap: false,
            formatter: (value: number) => {
              const d = new Date(value);
              const quarter = Math.floor(d.getMonth() / 3) + 1;

              return `Q${quarter}`;
            }
          },

          splitLine: {
            show: true,
            lineStyle: {
              color: '#d9d9d9',
              width: 1
            }
          }
        },
        {
          // górna linia: lata wycentrowane nad kwartałami
          type: 'category',
          position: 'top',
          data: chartData.years,

          axisLabel: {
            hideOverlap: false,
            margin: 8,
            fontWeight: 'bold'
          },

          axisTick: {
            show: false
          },

          axisLine: {
            show: false
          },

          splitLine: {
            show: false
          }
        }
      ],

      yAxis: {
        type: 'category',
        inverse: true,
        data: chartData.labels,
        axisTick: {
          show: false
        }
      },

      series: [
        {
          name: 'Voraussichtliche Bauzeit',
          type: 'custom',
          xAxisIndex: 0,
          renderItem: this.renderConstructionBar,
          encode: {
            x: [1, 2],
            y: 0
          },
          data: chartData.constructionBars,
          markLine: {
            silent: true,
            symbol: 'none',
            label: {
              show: true,
              formatter: (params: any) => params.name,
              position: 'insideEndTop'
            },
            data: [
              ...(chartData.latestProjectStart
                ? [{
                    name: 'Spätest möglicher Projektbeginn',
                    xAxis: chartData.latestProjectStart.getTime()
                  }]
                : []),
              {
                name: 'Heute',
                xAxis: chartData.today.getTime(),
                lineStyle: {
                  color: '#d9534f',
                  width: 2,
                  type: 'dashed'
                },
                label: {
                  color: '#d9534f'
                }
              }
            ],
            lineStyle: {
              color: '#000000',
              width: 2,
              type: 'solid'
            }
          }
        },

        {
          name: 'Frühester Baubeginn',
          type: 'scatter',
          xAxisIndex: 0,
          symbolSize: 10,
          itemStyle: {
            color: '#9ecae1'
          },
          data: chartData.earlyPoints,

          markLine: {
            silent: true,
            symbol: 'none',
            label: {
              show: false
            },
            lineStyle: {
              color: '#8c8c8c',
              width: 2,
              type: 'solid'
            },
            data: this.buildYearLines(chartData.minDate, chartData.maxDate)
          }
        },

        {
          name: 'Wunsch Baubeginn',
          type: 'scatter',
          xAxisIndex: 0,
          symbolSize: 15,
          itemStyle: {
            color: '#005CA9'
          },
          data: chartData.wishPoints
        },

        {
          name: 'Späteste Inbetriebnahme',
          type: 'scatter',
          xAxisIndex: 0,
          symbolSize: 11,
          itemStyle: {
            color: (params: any) => {
              const d = params.data?.raw;

              const constructionEnd = this.toDate(
                this.roadWorkActivityFeature?.properties?.endOfConstruction
              );

              if (d?.late && constructionEnd && d.late < constructionEnd) {
                return '#d9534f';
              }

              return '#b3cf3a';
            },
            borderColor: '#5f7f00',
            borderWidth: 1
          },
          data: chartData.latePoints
        }
      ]
    });

    this.chartInstance.resize();
  }

  private buildTimelineChartData() {
    const needs = this.needsOfActivityService.assignedRoadWorkNeeds ?? [];    

    const sortedNeeds = [...needs].sort((a, b) => {
      if (a.properties.isPrimary) {
        return -1;
      }

      if (b.properties.isPrimary) {
        return 1;
      }

      const aEarly = this.toDate(a.properties.finishEarlyTo)?.getTime() ?? 0;
      const bEarly = this.toDate(b.properties.finishEarlyTo)?.getTime() ?? 0;

      if (aEarly !== bEarly) {
        return aEarly - bEarly;
      }

      const aWish = this.toDate(a.properties.finishOptimumTo)?.getTime() ?? 0;
      const bWish = this.toDate(b.properties.finishOptimumTo)?.getTime() ?? 0;

      if (aWish !== bWish) {
        return aWish - bWish;
      }

      const aLate = this.toDate(a.properties.finishLateTo)?.getTime() ?? 0;
      const bLate = this.toDate(b.properties.finishLateTo)?.getTime() ?? 0;

      return aLate - bLate;
    });

    const labels = sortedNeeds.map(need =>
      need.properties.orderer?.organisationalUnit?.abbreviation ?? need.properties.name
    );

    const allDates: Date[] = [];
    const today = new Date();
    allDates.push(today);

    const earlyPoints: any[] = [];
    const wishPoints: any[] = [];
    const latePoints: any[] = [];
    const constructionBars: any[] = [];

    const latestPossibleStarts: Date[] = [];

    sortedNeeds.forEach((need, index) => {
      const p = need.properties;
      const label = labels[index];

      const early = this.toDate(p.finishEarlyTo);
      const wish = this.toDate(p.finishOptimumTo);
      const late = this.toDate(p.finishLateTo);

      const durationValue = Number(p.constructionDurationDays);
      const constructionDurationDays =
        Number.isFinite(durationValue) && durationValue > 0
          ? durationValue
          : 0;
      const constructionDurationMonths = constructionDurationDays / 30;

      let constructionStart: Date | undefined;
      const constructionEnd = late;

      if (late && constructionDurationMonths > 0) {
        constructionStart = new Date(late);
        constructionStart.setMonth(
          constructionStart.getMonth() - constructionDurationMonths
        );
      }

      if (constructionStart) {
        latestPossibleStarts.push(constructionStart);
      }

      const raw = {
        label,
        early,
        wish,
        late,
        constructionStart,
        constructionEnd,
        constructionDurationDays,
        isPrimary: p.isPrimary
      };

      if (early) {
        allDates.push(early);
        earlyPoints.push({
          value: [early, index],
          raw
        });
      }

      if (wish) {
        allDates.push(wish);
        wishPoints.push({
          value: [wish, index],
          raw
        });
      }

      if (late) {
        allDates.push(late);
        latePoints.push({
          value: [late, index],
          raw
        });
      }

      if (constructionStart && constructionEnd) {
        allDates.push(constructionStart, constructionEnd);

        constructionBars.push({
          value: [index, constructionStart, constructionEnd],
          raw
        });
      }
    });

    const yearsFromDates = allDates.map(d => d.getFullYear());
    const currentYear = new Date().getFullYear();

    const minYear = yearsFromDates.length ? Math.min(...yearsFromDates) : currentYear;
    const maxYear = yearsFromDates.length ? Math.max(...yearsFromDates) : currentYear;

    const years: string[] = [];

    for (let year = minYear; year <= maxYear; year++) {
      years.push(`${year}`);
    }

    const latestProjectStart = latestPossibleStarts.length
      ? new Date(Math.min(...latestPossibleStarts.map(d => d.getTime())))
      : undefined;

    return {
      labels,
      earlyPoints,
      wishPoints,
      latePoints,
      constructionBars,

      minDate: `${minYear}-01-01`,
      maxDate: `${maxYear}-12-31`,

      quarterCount: years.length * 4,
      years,

      latestProjectStart,
      today
    };
  }

  private buildYearLines(minDate: string, maxDate: string) {
    const minYear = new Date(minDate).getFullYear();
    const maxYear = new Date(maxDate).getFullYear();

    const lines: any[] = [];

    for (let year = minYear; year <= maxYear; year++) {
      lines.push({
        xAxis: `${year}-01-01`
      });
    }

    return lines;
  }

  /**
   * Event handler for "Vorgehensvorschlag" button.
   * Generates a Word document (.docx) with project information (similar to SKS-Protokoll).
   */
  async onProjectProposalClick() {
    if (!this.roadWorkActivityFeature) {
      this.snckBar.open('Bauvorhaben nicht geladen', '', { duration: 3000 });
      return;
    }

    try {
      this.snckBar.open('Vorgehensvorschlag wird generiert...', '', { duration: 2000 });

      // Get logo from environment if available
      const logoUrl = "assets/win_logo.png";
      const headerSubtitle = 'Vorgehensvorschlag';
      const timelineChartImage = this.getTimelineChartImage() ?? undefined;

      // Generate the report
      const blob = await this.docxWordService.generateProjectProposalReport(
        this.roadWorkActivityFeature.properties,
        logoUrl,
        headerSubtitle,
        timelineChartImage
      );

      
      // Save the file with a meaningful name
      const projectNo = this.roadWorkActivityFeature.properties.roadWorkActivityNo || 'Bauvorhaben';
      const fileName = `Vorgehensvorschlag_${projectNo}.docx`;
      saveAs(blob, fileName);

      this.snckBar.open('Vorgehensvorschlag erfolgreich generiert', '', { duration: 3000 });
    } catch (err) {
      console.error('onProjectProposalClick: error', err);
      this.snckBar.open('Fehler beim Generieren des Vorgehensvorschlags', '', { duration: 4000 });
    }
  }

  onPrestudySksChange() {
    if (this.roadWorkActivityFeature) {
      this.roadWorkActivityFeature.properties.prestudy = this.roadWorkActivityFeature?.properties.prestudySks;
    }
  }

  openSuspendDialog(): void {
    if (!this.roadWorkActivityFeature) {
      return;
    }

    this.roadWorkActivityFeature.properties.commentStartSuspended = '';
    this.showSuspendDialog = true;
  }

  closeSuspendDialog(): void {
    this.showSuspendDialog = false;
  }

  confirmSuspend(): void {
    const activity = this.roadWorkActivityFeature;

    if (!activity) {
      return;
    }

    const comment =
      activity.properties.commentStartSuspended?.trim();

    if (!comment) {
      this.snckBar.open(
        'Bitte geben Sie einen Grund für die Sistierung an.',
        '',
        { duration: 4000 }
      );
      return;
    }

    activity.properties.commentStartSuspended = comment;
    this.showSuspendDialog = false;

    this.update(false, 'suspended');
  }

  resumeSuspendedActivity(): void {
    const activity = this.roadWorkActivityFeature;

    if (!activity?.properties?.statusBeforeSuspended) {
      this.snckBar.open(
        'Der vorherige Status ist nicht gespeichert.',
        '',
        { duration: 4000 }
      );
      return;
    }

    this.update(false, activity.properties.statusBeforeSuspended);
  }

  getStatusLabel(status?: string | null): string {
    switch (status) {
      case 'review':
        return 'in Prüfung';

      case 'inconsult1':
        return 'in Bedarfsklärung – 1. Iteration';

      case 'verified1':
        return 'verifiziert – 1. Iteration';

      case 'inconsult2':
        return 'in Bedarfsklärung – 2. Iteration';

      case 'verified2':
        return 'verifiziert – 2. Iteration';

      case 'reporting':
        return 'in Stellungnahme';

      case 'coordinated':
        return 'koordiniert';

      case 'prestudy':
        return 'Vorstudie';

      default:
        return status || 'nicht bekannt';
    }
  }

  formatQuarter(value: Date | string | null | undefined): string {
    if (!value) {
      return '-';
    }

    const date = value instanceof Date ? value : new Date(value);

    if (Number.isNaN(date.getTime())) {
      return '-';
    }

    const quarter = Math.floor(date.getMonth() / 3) + 1;

    return `${quarter}.Q ${date.getFullYear()}`;
  }

  getFilteredProjectTypes(isMinorWork: boolean | null) {
    return this.availableProjectTypes.filter(
      projectType => isMinorWork === null || projectType.isMinorWork === isMinorWork
    );
  }
  
  showNoMinorWorkButton(): boolean {
    if (this.roadWorkActivityFeature?.properties.isMinorWork === true &&
      this.roadWorkActivityFeature?.properties.projectType === "type_k" &&
      this.roadWorkActivityFeature?.properties.isPrivate == false &&
      this.roadWorkActivityFeature?.properties.status !== "archived") {

      let chosenRole = this.userService.getLocalUser().chosenRole;
      if (chosenRole === "administrator" || chosenRole === "territorymanager") {
        return true;
      }
    }
    return false;
  }

  archiveNeedMinorAndRoadWorkActivity() {

    const dialogRef = this.dialog.open(ActivityArchiveDialogComponent);

    dialogRef.afterClosed().subscribe((confirmed: boolean) => {
      if (confirmed === true) {

        // the minor work need to create the new need from
        let minorNeedToClone = this.needsOfActivityService.assignedRoadWorkNeeds[0];

        if (!this.roadWorkActivityFeature?.properties || !minorNeedToClone?.properties) {
          // nothing to archive
          return;
        }

        // first create the new need
        this.roadWorkNeedService.createNeedFromMinorWork(minorNeedToClone.properties.uuid)
          .subscribe({
            next: (createdResourceResult) => {
              ErrorMessageEvaluation._evaluateErrorMessage(createdResourceResult);
              if (createdResourceResult.errorMessage.trim().length !== 0) {
                this.snckBar.open(createdResourceResult.errorMessage, "", {
                  duration: 4000
                });
              }
              else {

                // check again to satisfy compiler
                if (!this.roadWorkActivityFeature?.properties) {
                  return;
                }

                // archive activity (minor need will be archived as well, because is child of activity)
                this.roadWorkActivityFeature.properties.status = "archived";
                this.save().then(() => {
                  // this will be executeted anyways, even when save() failes

                  // create email for owner of the need
                  const empfaenger = minorNeedToClone.properties.orderer?.mailAddress;
                  const body = 'Ihre Kleinmassnahme wurde abgelehnt.';
                  window.open(`mailto:${empfaenger}?body=${encodeURIComponent(body)}`);

                  //this.router.navigate(['/activities']);
                });
              }
            }
          });
      }
    });
  }
}