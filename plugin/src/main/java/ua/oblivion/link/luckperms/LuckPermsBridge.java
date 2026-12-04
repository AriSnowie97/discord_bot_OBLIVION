package ua.oblivion.link.luckperms;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.event.EventBus;
import net.luckperms.api.event.EventSubscription;
import net.luckperms.api.event.node.NodeMutateEvent;
import net.luckperms.api.event.user.UserDataRecalculateEvent;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.model.user.User;
import net.luckperms.api.node.NodeType;
import net.luckperms.api.node.types.InheritanceNode;
import net.luckperms.api.query.QueryOptions;
import org.slf4j.Logger;
import ua.oblivion.link.database.DatabaseManager;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public final class LuckPermsBridge {

    private static final Gson GSON = new Gson();

    private final LuckPerms luckPerms;
    private final DatabaseManager db;
    private final Logger logger;
    private final List<EventSubscription<?>> subscriptions = new ArrayList<>();

    public record UserGroupSnapshot(UUID uuid, String username, String primaryGroup, String groupsJson) {}

    public LuckPermsBridge(Object pluginInstance, DatabaseManager db, Logger logger) {
        this.luckPerms = LuckPermsProvider.get();
        this.db = db;
        this.logger = logger;

        EventBus bus = luckPerms.getEventBus();
        subscriptions.add(bus.subscribe(pluginInstance, UserDataRecalculateEvent.class, this::onUserDataRecalculate));
        subscriptions.add(bus.subscribe(pluginInstance, NodeMutateEvent.class, this::onNodeMutate));
        logger.info("Subscribed to LuckPerms user group events.");
    }

    public void close() {
        for (EventSubscription<?> sub : subscriptions) {
            sub.close();
        }
        subscriptions.clear();
    }

    private void onUserDataRecalculate(UserDataRecalculateEvent event) {
        User user = event.getUser();
        if (!db.isLinkedCached(user.getUniqueId())) {
            return;
        }
        CompletableFuture.runAsync(() -> syncUserObject(user, user.getUsername(), true));
    }

    private void onNodeMutate(NodeMutateEvent event) {
        if (!event.isUser()) {
            return;
        }
        User user = (User) event.getTarget();
        if (!db.isLinkedCached(user.getUniqueId())) {
            return;
        }
        CompletableFuture.runAsync(() -> syncUserObject(user, user.getUsername(), true));
    }

    /**
     * Extracts all active non-expired groups and their LuckPerms weights for a User.
     */
    public UserGroupSnapshot extractSnapshot(User user, String fallbackName) {
        // Purge expired temporary nodes before inspecting active groups
        user.auditTemporaryNodes();

        Map<String, Integer> groupWeights = new LinkedHashMap<>();

        // 1. All inherited groups (global / non-contextual)
        Collection<Group> inherited = user.getInheritedGroups(QueryOptions.nonContextual());
        for (Group g : inherited) {
            OptionalInt w = g.getWeight();
            groupWeights.put(g.getName().toLowerCase(), w.isPresent() ? w.getAsInt() : null);
        }

        // 2. Active non-expired direct inheritance nodes (captures any contextual groups as well)
        for (InheritanceNode node : user.getNodes(NodeType.INHERITANCE)) {
            if (!node.getValue() || node.hasExpired()) {
                continue;
            }
            String gName = node.getGroupName().toLowerCase();
            if (!groupWeights.containsKey(gName)) {
                Group loadedGroup = luckPerms.getGroupManager().getGroup(gName);
                Integer weight = (loadedGroup != null && loadedGroup.getWeight().isPresent())
                        ? loadedGroup.getWeight().getAsInt()
                        : null;
                groupWeights.put(gName, weight);
            }
        }

        String primaryGroup = user.getPrimaryGroup();
        if (primaryGroup == null || primaryGroup.isBlank()) {
            primaryGroup = "default";
        } else {
            primaryGroup = primaryGroup.toLowerCase();
        }

        if (!groupWeights.containsKey(primaryGroup)) {
            Group pg = luckPerms.getGroupManager().getGroup(primaryGroup);
            Integer weight = (pg != null && pg.getWeight().isPresent()) ? pg.getWeight().getAsInt() : null;
            groupWeights.put(primaryGroup, weight);
        }

        // Canonical deterministic ordering so JSON equality checks are stable
        List<Map.Entry<String, Integer>> sorted = new ArrayList<>(groupWeights.entrySet());
        sorted.sort(Comparator.comparing(Map.Entry::getKey));

        JsonArray arr = new JsonArray();
        for (Map.Entry<String, Integer> entry : sorted) {
            JsonObject obj = new JsonObject();
            obj.addProperty("name", entry.getKey());
            if (entry.getValue() != null) {
                obj.addProperty("weight", entry.getValue());
            } else {
                obj.add("weight", null);
            }
            arr.add(obj);
        }

        String username = user.getUsername();
        if (username == null || username.isBlank()) {
            username = fallbackName != null ? fallbackName : user.getUniqueId().toString();
        }

        return new UserGroupSnapshot(user.getUniqueId(), username, primaryGroup, GSON.toJson(arr));
    }

    /**
     * Loads a user from LuckPerms (from memory if online, or storage if offline) and saves their groups to DB.
     * Emits GROUPS_CHANGED if the snapshot changed and emitEvent is true.
     */
    public CompletableFuture<UserGroupSnapshot> syncByUuidAsync(UUID uuid, String fallbackName, boolean emitEvent) {
        User cached = luckPerms.getUserManager().getUser(uuid);
        CompletableFuture<User> userFuture = (cached != null)
                ? CompletableFuture.completedFuture(cached)
                : luckPerms.getUserManager().loadUser(uuid);

        return userFuture.thenApply(user -> syncUserObject(user, fallbackName, emitEvent));
    }

    /**
     * Resolves an offline or online Minecraft username to UUID via LuckPerms and loads their groups.
     */
    public CompletableFuture<Optional<UserGroupSnapshot>> lookupAndLoadByNameAsync(String username) {
        return luckPerms.getUserManager().lookupUniqueId(username).thenCompose(uuid -> {
            if (uuid == null) {
                return CompletableFuture.completedFuture(Optional.empty());
            }
            return luckPerms.getUserManager().loadUser(uuid).thenApply(user -> {
                if (user == null) {
                    return Optional.empty();
                }
                UserGroupSnapshot snap = extractSnapshot(user, username);
                try {
                    db.upsertPlayerGroupsIfChanged(snap.uuid(), snap.username(), snap.primaryGroup(), snap.groupsJson());
                } catch (SQLException e) {
                    logger.error("Failed to persist LuckPerms groups for {}: {}", username, e.getMessage());
                }
                return Optional.of(snap);
            });
        });
    }

    public UserGroupSnapshot syncUserObject(User user, String fallbackName, boolean emitEvent) {
        UserGroupSnapshot snap = extractSnapshot(user, fallbackName);
        try {
            boolean changed = db.upsertPlayerGroupsIfChanged(
                    snap.uuid(),
                    snap.username(),
                    snap.primaryGroup(),
                    snap.groupsJson()
            );
            if (changed && emitEvent) {
                Optional<String> discordIdOpt = db.findDiscordIdByMcUuid(snap.uuid());
                if (discordIdOpt.isPresent()) {
                    JsonObject payload = new JsonObject();
                    payload.addProperty("mcName", snap.username());
                    payload.addProperty("primaryGroup", snap.primaryGroup());
                    db.emitSyncEvent("GROUPS_CHANGED", snap.uuid(), discordIdOpt.get(), payload);
                }
            }
        } catch (SQLException e) {
            logger.error("Failed to sync LuckPerms groups for {}: {}", snap.uuid(), e.getMessage());
        }
        return snap;
    }

    /**
     * Audits every linked account in PostgreSQL against LuckPerms to catch expired
     * temporary groups even while players are offline.
     */
    public void auditAllLinkedUsers() {
        try {
            List<DatabaseManager.LinkedAccountRow> linked = db.findAllLinkedAccounts();
            for (DatabaseManager.LinkedAccountRow row : linked) {
                try {
                    syncByUuidAsync(row.mcUuid(), row.mcName(), true).join();
                } catch (Exception e) {
                    logger.warn("Periodic LuckPerms audit failed for {} ({}): {}",
                            row.mcName(), row.mcUuid(), e.getMessage());
                }
            }
        } catch (SQLException e) {
            logger.error("Failed to list linked accounts during periodic LuckPerms audit: {}", e.getMessage());
        }
    }
}
